import { join } from "node:path";
import type { DeviceView } from "@shared/devices";
import type { FmEvent } from "@shared/events";
import {
  PERSON_TERMINAL_CLOSED_ORDER,
  PERSON_TERMINAL_END_ORDER,
  PERSON_TERMINAL_LIST_ORDER,
  PERSON_TERMINAL_OPEN_ORDER,
  type PersonTerminalEnd,
} from "@shared/personTerminals";
import { TERMINAL_HOME_ID } from "@shared/terminalStep";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { OPEN_TERMINAL } from "../connection/openTerminalCompatibility";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { HomeTerminals, type HomeTerminalsOptions } from "./homeTerminals";
import { terminalTasks } from "./taskCopies";
import { TerminalFile } from "./terminalFile";

// The rules (docs/terminals.md, "In a task's working copy"). Closing a task,
// or moving it to another computer, ends every terminal the home knows in the
// working copy it left and no other, whatever opens, closes, reopens, moves,
// restarts and lost links came in which order, and waits for none of them. And
// a task's terminal opens only in that task's own working copy on its own
// computer, never for work that runs in a container, a guest or a cloud
// sandbox. Every case runs on the real terminals, file and task lookup.

const BOX = "box";
const SHED = "shed";
const SIZE = { cols: 20, rows: 4 };
const copyAt = (computer: string, id: string) => `/work/${computer}/${id}`;
const device = (id: string): DeviceView =>
  ({ id, name: id, kind: "work", pairedAt: 1, inReach: true, runs: [] }) as never;

type Shell = { run: string; folder: string };

/** Computers whose shells outlive the home's app, except its own, which end with it. */
async function world(tasks: Map<string, Partial<TaskRecord>>, runsIn: () => unknown = () => null) {
  const path = join(scratchDir("infinitary-task-terminals-"), "terminals.json");
  const shells = new Map<string, Map<string, Shell>>(
    [TERMINAL_HOME_ID, BOX, SHED].map((id) => [id, new Map()]),
  );
  const waiting = new Map<string, (end: PersonTerminalEnd) => void>();
  const events: FmEvent[] = [];
  const notes: string[] = [];
  /** Every shell that ever started. */
  const ran = new Set<string>();
  const told: string[] = [];
  let linked = true;
  let contact: (event: { deviceId: string; contact: string }) => void = () => {};
  /** Holds a shell's answer back until the order says what became of it. */
  let holding: ((go: "answer" | "lose") => void) | undefined;
  let hold = false;
  const on = (computer: string) => shells.get(computer) as Map<string, Shell>;
  const held = ({ run, folder }: Shell) => ({
    run,
    folder,
    home: false,
    shell: "zsh",
    startedAt: 1,
  });
  const begins = (computer: string, shell: Shell) => {
    ran.add(shell.run);
    on(computer).set(shell.run, shell);
  };
  const start = async (computer: string, shell: Shell) => {
    if (hold) {
      hold = false;
      const went = await new Promise<"answer" | "lose">((go) => {
        holding = go;
      });
      begins(computer, shell);
      if (went === "lose") throw new Error("out of reach");
    } else begins(computer, shell);
    return { opened: true, terminal: held(shell) };
  };
  const end = (computer: string, run: string) => {
    on(computer).delete(run);
    waiting.get(run)?.({ how: "closed" });
    waiting.delete(run);
    return { ended: true } as const;
  };
  const closed = async (run: string) =>
    new Promise<PersonTerminalEnd>((hear) => {
      if (![...shells.values()].some((each) => each.has(run))) return hear({ how: "closed" });
      waiting.set(run, hear);
    });
  const service = {
    get: (id: string) => tasks.get(id),
    listLive: () => [...tasks.values()],
    placement: { runsInOf: runsIn },
    eventsOfKinds: (id: string) =>
      notes
        .filter((each) => each.startsWith(id))
        .map((each) => ({ data: { terminal: each.slice(id.length) } })),
    note: (id: string, _said: unknown, { data }: { data: { terminal: string } }) =>
      notes.push(`${id}${data.terminal}`),
  } as unknown as TaskService;
  const startApp = async () =>
    new HomeTerminals({
      own: {
        open: (ask: Shell) => start(TERMINAL_HOME_ID, ask),
        end: async (run: string) => end(TERMINAL_HOME_ID, run),
        closed,
        policyChanged: () => {},
        dispose: () => on(TERMINAL_HOME_ID).clear(),
      } as unknown as HomeTerminalsOptions["own"],
      routes: {
        place: () => {},
        placeOf: () => undefined,
        dispose: () => {},
      } as unknown as HomeTerminalsOptions["routes"],
      file: await TerminalFile.open(path),
      devices: () => [device(BOX), device(SHED)],
      work: {
        version: () => ({ changes: [OPEN_TERMINAL] }),
        inReach: () => linked,
        onWorkDevice: (hear: typeof contact) => {
          contact = hear;
          return () => {};
        },
        ask: async (computer: string, channel: string, [ask]: [Shell | string]) => {
          if (!linked) throw new Error("out of reach");
          if (channel === PERSON_TERMINAL_CLOSED_ORDER) return closed(ask as string);
          if (channel === PERSON_TERMINAL_OPEN_ORDER) return start(computer, ask as Shell);
          if (channel === PERSON_TERMINAL_LIST_ORDER) return [...on(computer).values()].map(held);
          if (channel === PERSON_TERMINAL_END_ORDER) return end(computer, (ask as Shell).run);
          throw new Error(channel);
        },
      } as unknown as HomeTerminalsOptions["work"],
      homeName: () => "home",
      tasks: terminalTasks({
        tasks: service,
        placed: { copyFolder: copyAt },
        nameOf: (computer) => computer,
        tell: (id) => told.push(id),
      }),
      projects: () => [],
      off: () => false,
      emit: (event) => events.push(event),
      changed: () => {},
      askAgainMs: 1,
    });
  let app = await startApp();
  const reached = () => {
    for (const deviceId of [BOX, SHED]) contact({ deviceId, contact: "in-reach" });
  };
  return {
    events,
    notes,
    told,
    ran,
    alive: () => [...shells.values()].flatMap((each) => [...each.keys()]).sort(),
    shells,
    app: () => app,
    holdNext: () => {
      hold = true;
    },
    went: (how: "answer" | "lose") => holding?.(how),
    down: () => {
      linked = false;
    },
    up: () => {
      linked = true;
      reached();
    },
    restart: async () => {
      app.dispose();
      app = await startApp();
      if (linked) reached();
    },
  };
}

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());

const settle = async () => {
  // A lost link is asked again after a wait, which runs no clock here.
  await vi.advanceTimersByTimeAsync(2);
};

const STEPS = [
  "open",
  "open elsewhere",
  "ask",
  "answer",
  "lose",
  "close",
  "close at quit",
  "reopen",
  "move",
  "link down",
  "link up",
  "restart",
] as const;
type Step = (typeof STEPS)[number];
const LONGEST = 5;

/** What the steps so far leave possible next, so no case repeats another with a step that does nothing. */
function possible(at: string, before: readonly Step[]): Step[] {
  let linked = true;
  let closed = false;
  let asked = false;
  for (const step of before) {
    if (step === "link down") linked = false;
    if (step === "link up") linked = true;
    if (step === "close" || step === "close at quit") closed = true;
    if (step === "reopen") closed = false;
    if (step === "ask") asked = true;
    if (step === "answer" || step === "lose") asked = false;
    if (step === "lose") linked = false;
  }
  const there = at !== TERMINAL_HOME_ID;
  const reached = linked || !there;
  return STEPS.filter((step) => {
    if (step === "open") return !closed && reached && !asked;
    if (step === "open elsewhere") return reached && !asked && !before.includes(step);
    if (step === "ask") return !closed && reached && !asked;
    if (step === "answer") return asked && reached;
    if (step === "lose") return asked && there && linked;
    if (step === "close") return !closed;
    if (step === "close at quit") return !closed && !asked;
    if (step === "reopen") return closed;
    if (step === "move") return there && !closed;
    if (step === "link down") return there && linked && !asked;
    if (step === "link up") return !linked;
    return !asked;
  });
}

async function runs(at: string, steps: readonly Step[]): Promise<void> {
  const said = `${at}: ${steps.join(", ")}`;
  const task: Partial<TaskRecord> & { id: string } = {
    id: "t1",
    key: "SHOP-1",
    title: "Fix the till",
    kind: "work",
    status: "active",
    startedAt: 1,
    worktreeDir: copyAt(at, "t1"),
    ...(at === TERMINAL_HOME_ID ? {} : { deviceId: at }),
  };
  const w = await world(new Map([["t1", task]]));
  const now = () => task.deviceId ?? TERMINAL_HOME_ID;
  /** Each terminal a close or a move should end, each the home knows of by its computer, and each that ended with the app. */
  const doomed = new Set<string>();
  const known = new Map<string, string>();
  const gone = new Set<string>();
  let count = 0;
  let asking: { run: string; on: string; answer: Promise<unknown> } | undefined;
  const lost = new Map<string, string>();
  const hears = (run: string, on: string) => {
    known.set(run, on);
    if (task.status === "done" || now() !== on) doomed.add(run);
  };
  const leaves = () => {
    for (const [run, on] of known)
      if (!gone.has(run) && (task.status === "done" || now() !== on)) doomed.add(run);
  };
  for (const step of steps) {
    const run = `run-${++count}`;
    if (step === "open") {
      const on = now();
      await w.app().openTask({ run, task: "t1", ...SIZE });
      hears(run, on);
    } else if (step === "open elsewhere")
      await w.app().open({ run: "other", computer: at, folder: "/srv/shop", ...SIZE });
    else if (step === "ask") {
      w.holdNext();
      asking = { run, on: now(), answer: w.app().openTask({ run, task: "t1", ...SIZE }) };
      asking.answer.catch(() => undefined);
      await settle();
    } else if (step === "answer" && asking) {
      w.went("answer");
      await asking.answer;
      hears(asking.run, asking.on);
    } else if (step === "lose" && asking) {
      w.down();
      w.went("lose");
      await asking.answer.catch(() => undefined);
      lost.set(asking.run, asking.on);
    } else if (step === "close" || step === "reopen") {
      task.status = step === "close" ? "done" : "active";
      expect(
        w.app().tasksChanged((id) => id === "t1"),
        said,
      ).toBeUndefined();
      leaves();
    } else if (step === "close at quit") {
      // The app is gone before its terminals hear of the close.
      if (at === TERMINAL_HOME_ID) for (const each of w.ran) if (!doomed.has(each)) gone.add(each);
      task.status = "done";
      await w.restart();
      leaves();
    } else if (step === "move") {
      task.deviceId = now() === BOX ? SHED : BOX;
      w.app().tasksChanged((id) => id === "t1");
      leaves();
    } else if (step === "link down") w.down();
    else if (step === "link up") w.up();
    else if (step === "restart") {
      await w.restart();
      if (at === TERMINAL_HOME_ID) for (const each of w.ran) if (!doomed.has(each)) gone.add(each);
    }
    await settle();
    // The computer names a shell whose answer was lost once its link is back.
    const linked = !["lose", "link down"].includes(
      steps.slice(0, count).findLast((each) => ["lose", "link down", "link up"].includes(each)) ??
        "",
    );
    if (linked) {
      for (const [each, on] of lost) hears(each, on);
      lost.clear();
    }
  }
  w.up();
  await settle();
  for (const [each, on] of lost) hears(each, on);
  const opened = [...known.keys(), ...(steps.includes("open elsewhere") ? ["other"] : [])];
  expect(w.alive(), said).toEqual(
    opened.filter((each) => !doomed.has(each) && !gone.has(each)).sort(),
  );
  // Activity counts each one a close or a move ended, and the task's record names each that opened there.
  const counted = w.events.flatMap((event) =>
    event.type === "task_terminals_ended" ? [event.count] : [],
  );
  expect(
    counted.reduce((sum, each) => sum + each, 0),
    said,
  ).toBe(doomed.size);
  expect(new Set(w.notes).size, said).toBe(w.notes.length);
  expect(w.told.length, said).toBe(w.notes.length);
  w.app().dispose();
}

it.each([
  [TERMINAL_HOME_ID, 1353],
  [BOX, 5361],
])(
  "ends exactly the terminals in the working copy a closed or moved task left on %s, in every order of up to five steps",
  async (at, orders) => {
    let tried = 0;
    const from = async (steps: readonly Step[]): Promise<void> => {
      if (steps.some((step) => step === "open" || step === "ask")) {
        tried++;
        await runs(at, steps);
      }
      if (steps.length === LONGEST) return;
      for (const next of possible(at, steps)) await from([...steps, next]);
    };
    await from([]);
    expect(tried).toBe(orders);
  },
  300_000,
);

it("opens a task's terminal only in its own working copy on its own computer, in every state of the task", async () => {
  const either = [false, true];
  let tried = 0;
  for (const kind of ["work", "question"])
    for (const started of either)
      for (const status of ["open", "active", "done", "dropped"])
        for (const at of [TERMINAL_HOME_ID, BOX])
          for (const reader of either)
            for (const inPlace of either)
              for (const copied of either)
                for (const runsIn of [null, "docker", "lima", "cloud"]) {
                  tried++;
                  const task = {
                    id: "t1",
                    key: "SHOP-1",
                    title: "Fix the till",
                    kind,
                    status,
                    repoDir: "/srv/shop",
                    worktreeDir: copied && at === TERMINAL_HOME_ID ? copyAt(at, "t1") : "",
                    ...(started ? { startedAt: 1 } : {}),
                    ...(at === BOX ? { deviceId: BOX } : {}),
                    shape: {
                      ...(reader ? { unsafe_data_reader: true } : {}),
                      ...(inPlace ? { in_place: true } : {}),
                    },
                  } as unknown as Partial<TaskRecord>;
                  const other = { ...task, id: "t2", key: "SHOP-2", deviceId: SHED };
                  const w = await world(
                    new Map([
                      ["t2", other],
                      ["t1", task],
                    ]),
                    () => runsIn,
                  );
                  const said = JSON.stringify({ task, runsIn });
                  const answer = await w.app().openTask({ run: "run-1", task: "t1", ...SIZE });
                  const folder =
                    at === BOX || copied ? copyAt(at, "t1") : inPlace ? "/srv/shop" : undefined;
                  const live = status === "open" || status === "active";
                  const opens =
                    kind === "work" &&
                    started &&
                    live &&
                    !reader &&
                    !runsIn &&
                    folder !== undefined;
                  expect(answer.opened, said).toBe(opens);
                  const shells = [...w.shells].flatMap(([computer, held]) =>
                    [...held.values()].map((shell) => [computer, shell.folder]),
                  );
                  expect(shells, said).toEqual(opens ? [[at, folder]] : []);
                  w.app().dispose();
                }
  expect(tried).toBe(2 * 2 * 4 * 2 * 2 * 2 * 2 * 4);
});
