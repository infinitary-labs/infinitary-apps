import { type DeviceView, deviceRunsWork } from "@shared/devices";
import {
  LEFT_CLAUDE_WORDS_CHANGE,
  type MovedConversation,
  SET_ASIDE_WORDS_CHANGE,
  SET_ASIDE_WORDS_ORDER,
  setAsideWordsOrders,
} from "@shared/outsideWordsSetAside";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { contractChange, listsChange } from "../connection/contractChanges";
import {
  type OutsideDue,
  READ_HOUR_MS,
  type SetAsideDeleted,
  type SetAsideOutside,
} from "../integrations";
import type { WorkDevices } from "../placed/workDevices";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskArchive } from "../tasks/taskArchive";
import { SetAsideWords } from "./outsideWordsSetAside";
import type { ClaudeClient } from "./setAsideRecords";
import { removeSetAsideSignIns } from "./setAsideTasks";

/** Computers that replace words from outside in the task folders set aside there (`set-aside-words.md`). */
const SET_ASIDE_WORDS = contractChange(SET_ASIDE_WORDS_CHANGE);

/** Computers that do so in the Claude client's files of conversations tasks left there, which the order names. */
const LEFT_CLAUDE_WORDS = contractChange(LEFT_CLAUDE_WORDS_CHANGE);

/** This computer among the places a pass reads; no device has an empty id. */
const HERE = "";

/** A conversation of a task that moved, and the computer the record says it was on. */
type LeftSession = MovedConversation & { deviceId: string };

/**
 * The words from outside in what moves and joins set aside, and in what a
 * task that moved to another computer left in the Claude client's files, on
 * the home and on each computer in reach that runs work
 * (docs/task-retention.md, "Words from outside"). Each place is read once
 * an hour, and at once on a delete; a computer out of reach or not updated
 * is asked at the first sweep after it is back, by then with any delete
 * made meanwhile. A slow place holds up no other place and no conversation.
 */
export class SetAsideEverywhere implements SetAsideOutside {
  /** When each place is read next; one never read is read now. */
  private readonly next = new Map<string, number>();
  private readonly running = new Map<string, Promise<readonly string[]>>();

  constructor(
    private readonly options: {
      here: Pick<SetAsideWords, "delete" | "deleteFiles">;
      work: Pick<WorkDevices, "ask" | "inReach" | "version">;
      /** The computers on the home's list that run work. */
      computers: () => readonly Pick<DeviceView, "id" | "name">[];
      /** The conversations of tasks that moved whose files may stand at a place, less those a run there can open. */
      left: (place: string) => readonly LeftSession[];
      now: () => number;
      log: (line: string) => void;
    },
  ) {}

  deleteFiles(taskId: string, files: readonly string[]): Promise<readonly string[]> {
    return this.options.here.deleteFiles(taskId, files);
  }

  /** The places whose hour is up, less one still reading. */
  async sweep(due: OutsideDue): Promise<void> {
    const now = this.options.now();
    await Promise.all(
      this.places()
        .filter((place) => !this.running.has(place) && (this.next.get(place) ?? now) <= now)
        .map((place) => this.read(place, due)),
    );
  }

  /** Every place in reach now, and the others at the first sweep they are back for. */
  async delete(due: OutsideDue): Promise<SetAsideDeleted> {
    this.next.clear();
    const changed = await Promise.all(this.places().map((place) => this.read(place, due)));
    return { changed: new Set(changed.flat()), later: this.later() };
  }

  private places(): string[] {
    const { work, computers } = this.options;
    return [
      HERE,
      ...computers()
        .map(({ id }) => id)
        .filter((id) => work.inReach(id) && this.lists(id, SET_ASIDE_WORDS)),
    ];
  }

  private lists(deviceId: string, change: typeof SET_ASIDE_WORDS): boolean {
    return listsChange(this.options.work.version(deviceId)?.changes, change);
  }

  /** The tasks that left a conversation on a computer that cannot be asked for it yet. */
  private later(): SetAsideDeleted["later"] {
    return this.options.computers().flatMap(({ id, name }) => {
      const reach = this.options.work.inReach(id);
      if (reach && this.lists(id, LEFT_CLAUDE_WORDS)) return [];
      const there = this.options.left(id).filter(({ deviceId }) => deviceId === id);
      return [...new Set(there.map(({ task }) => task))].map((reader) => ({
        reader,
        computer: name,
        until: reach ? ("update" as const) : ("reach" as const),
      }));
    });
  }

  /** One place's pass, after one still under way there; its failure is said and answers no task. */
  private read(place: string, due: OutsideDue): Promise<readonly string[]> {
    const before = this.running.get(place) ?? Promise.resolve([]);
    const run = before.then(async () => {
      try {
        const tasks =
          place === HERE
            ? await this.options.here.delete(due, this.options.left(HERE))
            : await this.ask(place, due);
        this.next.set(place, this.options.now() + READ_HOUR_MS);
        return tasks;
      } catch (error) {
        // One that went out of reach is asked again as soon as it is back; any other fault waits its hour.
        if (place === HERE || this.options.work.inReach(place))
          this.next.set(place, this.options.now() + READ_HOUR_MS);
        this.options.log(
          `[outside-data] set-aside folders${place && ` on ${place}`}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
    });
    this.running.set(place, run);
    void run.then(() => {
      if (this.running.get(place) === run) this.running.delete(place);
    });
    return run;
  }

  private async ask(deviceId: string, due: OutsideDue): Promise<readonly string[]> {
    return setAsideWordsOrders[SET_ASIDE_WORDS_ORDER].response.parse(
      await this.options.work.ask(deviceId, SET_ASIDE_WORDS_ORDER, [
        {
          ...due,
          ...(this.lists(deviceId, LEFT_CLAUDE_WORDS)
            ? {
                left: this.options
                  .left(deviceId)
                  .map(({ task, session, ranAt }) => ({ task, session, ranAt })),
              }
            : {}),
        },
      ]),
    ).tasks;
  }
}

/** What the home's record says of the tasks whose folders and conversations a pass meets. */
export type HomeTasks = {
  get: (taskId: string) => Pick<TaskRecord, "deviceId"> | undefined;
  archive: Pick<TaskArchive, "movedSessions" | "resumableConversations">;
};

/**
 * The task folders set aside, as the home cleans them: the sign-ins of those
 * here go now, since a move or join sets folders aside only around a start,
 * and the words from outside of every place at the outside-data pass.
 */
export function homeSetAsideWords(
  homeData: string,
  work: Pick<WorkDevices, "ask" | "inReach" | "version">,
  devices: { list(): readonly Pick<DeviceView, "id" | "kind" | "name">[] },
  now: () => number,
  client: Omit<ClaudeClient, "cleansHere" | "openHere" | "firstMateHere">,
  tasks: HomeTasks,
): SetAsideOutside {
  const log = (line: string) => console.warn(`[infinitary] ${line}`);
  void removeSetAsideSignIns(homeData);
  const computers = () => devices.list().filter((device) => deviceRunsWork(device.kind));
  // As `SavedOutsideData` visits a task: one on a computer no longer on the list has only its copy here.
  const cleansHere = (taskId: string) => {
    const record = tasks.get(taskId);
    return record !== undefined && !computers().some(({ id }) => id === record.deviceId);
  };
  // The sessions a run at this place can be in or open again; every other one no run opens.
  const openAt = (place: string, taskId: string) =>
    (place === HERE ? cleansHere(taskId) : tasks.get(taskId)?.deviceId === place)
      ? tasks.archive.resumableConversations(taskId)
      : [];
  const left = (place: string) => {
    const sessions = tasks.archive.movedSessions(
      CLAUDE_PROVIDER_ID,
      computers().map(({ id }) => id),
    );
    const open = new Map(
      [...new Set(sessions.map(({ taskId }) => taskId))].map((id) => [id, openAt(place, id)]),
    );
    return sessions
      .filter(({ taskId, conversation }) => !open.get(taskId)?.includes(conversation))
      .map(({ taskId, conversation, ranAt, deviceId }) => ({
        task: taskId,
        session: conversation,
        ranAt,
        deviceId,
      }));
  };
  return new SetAsideEverywhere({
    here: new SetAsideWords(homeData, log, {
      ...client,
      cleansHere,
      openHere: (taskId) => openAt(HERE, taskId),
    }),
    work,
    computers,
    left,
    now,
    log,
  });
}
