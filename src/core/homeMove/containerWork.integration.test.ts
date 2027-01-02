import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type SteppedDown, steppedDownSchema } from "@shared/devices";
import { saidLine, wordedLine } from "@shared/i18n/said";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ANSWERS_ALL,
  answering,
  type ContainerWorld,
  containerWorld,
  type HeldWork,
  inEach,
  installContainerApp,
  TASK,
  textAt,
  WORK,
} from "../../../tests/helpers/containerWork";
import { DEVICE, MOVE } from "../../../tests/helpers/workTakeoverWorld";
import { JoinedHome } from "../devices/joinedHome";
import { endEveryContainer } from "../environments/computerEnvironments";
import { cleanUp, containersKept } from "../helper/cleanUp";
import { PlacedTasks } from "../helper/placedTasks";
import { helperStatus } from "../helper/run";
import { helperWords } from "../helper/words";
import { openDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { handOverWork, madeSinceOf } from "./handOver";
import { HandOverJournal, undoHandOver } from "./handOverJournal";
import { endJoinedContainers } from "./joinedContainers";
import { containersLeftToTell, endSteppedDownContainers } from "./leftContainers";
import { MOVED_AWAY_DIR, setAsideRecord } from "./record";

/**
 * A computer's first mate changing while a task's container holds work
 * (docs/worker-environments.md, "When the first mate changes"). The rule, for
 * every kind of work a container can hold and every point at which its app can
 * stop answering: a container goes only once all its work is in the task's
 * folders on this computer, and until then it stays, at every later start here
 * too, and the person is told its name, what it holds and where the rest is.
 */

// Integration budget (docs/test-cohorts.md): real git over a real stream, in a world for each kind of work.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const log = () => {};
const PROOF = join("evidence", "proof.txt");
const TITLE = "Fix the header";

/** One way a first mate changes here. */
type Change = {
  of: "home" | "beside";
  before?: Parameters<typeof containerWorld>[2];
  /** Takes it, and answers what the person is told of containers. */
  take: (one: ContainerWorld) => Promise<string[]>;
  /** Where the task's own folder is after it, and where the record that names its container. */
  folder: (one: ContainerWorld) => string;
  record: (one: ContainerWorld) => string;
  /** What each later start of a first mate here does. */
  start: (one: ContainerWorld) => Promise<unknown>;
};

const aside = (one: ContainerWorld) => join(one.homeData, MOVED_AWAY_DIR, MOVE);

async function takeOver(one: ContainerWorld): Promise<HandOverJournal> {
  const { homeData, dataDir: workDir, resourcesDir, hostOf } = one;
  const journal = new HandOverJournal([], () => {}, madeSinceOf(homeData, MOVE));
  const containers = { resourcesDir, hostOf };
  await handOverWork({
    workDir,
    homeData,
    deviceId: DEVICE,
    move: MOVE,
    journal,
    log,
    ...containers,
  });
  return journal;
}

const toldOf = async ({ homeData }: ContainerWorld) =>
  (await containersLeftToTell(homeData)).map((line) => wordedLine(saidLine(line)));

const CHANGES: Record<string, Change> = {
  "its own steps down": {
    of: "home",
    take: async (one) => {
      const { dataDir: userData, resourcesDir, hostOf } = one;
      const earlier = { task: "Fix the title", at: 1, text: "Pushed the fix." };
      const steppedDown = { from: "Mac Studio", at: 2, since: 1, lines: [earlier] };
      const kept: SteppedDown[] = [];
      const lines = await endSteppedDownContainers({
        userData,
        resourcesDir,
        hostOf,
        steppedDown,
        keep: (each) => {
          // A quit from here on still leaves the container named.
          if (!kept.length) expect(each.lines[0]?.text).toContain(one.container);
          kept.push(each);
        },
        titleOf: (taskId) => (taskId === TASK ? TITLE : undefined),
        log,
      });
      const at = kept.at(-1)?.lines ?? [];
      expect(at).toEqual([...lines.map((text) => ({ task: TITLE, at: 2, text })), earlier]);
      setAsideRecord(userData, MOVE);
      return lines;
    },
    folder: (one) => join(aside(one), "crewmates", TASK),
    record: (one) => join(aside(one), "crewmates", TASK, "environment.json"),
    start: ({ dataDir, resourcesDir, hostOf }) =>
      endEveryContainer({
        dataDir,
        tasksDir: join(dataDir, "crewmates"),
        resourcesDir,
        hostOf,
        log,
      }),
  },
  "one takes its work over": {
    of: "beside",
    before: ({ homeData, dir }) => {
      const db = openDatabase(homeData);
      seedTask(new TaskService({ db }), {
        id: TASK,
        title: TITLE,
        deviceId: DEVICE,
        worktreeDir: dir,
        status: "idle",
      });
      db.close();
    },
    take: async (one) => {
      await takeOver(one);
      return toldOf(one);
    },
    folder: ({ homeData }) => join(homeData, "crewmates", TASK),
    record: (one) => join(aside(one), "work", "tasks", TASK, "environment.json"),
    start: ({ homeData, resourcesDir, hostOf }) =>
      endJoinedContainers({ homeData, resourcesDir, hostOf, log }),
  },
};

const worlds = new Map(
  Object.keys(CHANGES).map((change) => [change, new Map<string, ContainerWorld>()]),
);
let uninstall = () => {};

beforeAll(async () => {
  uninstall = await installContainerApp();
  await Promise.all(
    Object.entries(CHANGES).flatMap(([change, { of, before }]) =>
      Object.entries(WORK).map(async ([kind, { make }]) => {
        const proof = `echo proof >../../${of === "home" ? "crewmates" : "tasks"}/${TASK}/${PROOF}`;
        worlds.get(change)?.set(kind, await containerWorld(`${make}; ${proof}`, of, before));
      }),
    ),
  );
});

afterAll(async () => {
  // An exec removes its own folder once it ends, which this process has to live to see.
  await Promise.all(
    [...worlds.values()].flatMap((each) => [...each.values()]).map((one) => one.ended()),
  );
  uninstall();
});

const containerOf = (one: ContainerWorld) => one.computer().containers.get(one.container);

/** The change with the container app answering `answers` times, then every later start, and what must hold after each. */
async function changeOnce(change: Change, kind: string, one: ContainerWorld, answers: number) {
  const { files, holds } = WORK[kind] as HeldWork;
  const at = `${kind}, cut after ${answers}`;
  one.start();
  const said = (await change.take(answering(one, answers))).join("\n");
  const { silent } = one.app;
  /** Whether the container is there, once all its work is found in it, or else in the task's folders here. */
  const holdsAll = (when: string) => {
    const stays = containerOf(one) !== undefined;
    for (const [file, held] of Object.entries(files)) {
      const where = stays ? one.inContainer(file) : join(one.dir, file);
      expect(textAt(where, held !== null), when).toBe(held);
    }
    const proof = stays ? one.inside(join(one.record, PROOF)) : join(change.folder(one), PROOF);
    expect(textAt(proof, true), when).toBe("proof\n");
    return stays;
  };

  const stays = holdsAll(at);
  expect(said.includes(one.container), at).toBe(stays);
  expect(said.includes(one.dir), at).toBe(stays);
  if (!silent) {
    expect(stays, at).toBe(holds !== undefined);
    if (holds) expect(said, at).toContain(`so it stays: ${holds}.`);
  }
  for (const start of ["silent", "first", "second"]) {
    await change.start(answering(one, start === "silent" ? 0 : ANSWERS_ALL));
    const when = `${at}, its ${start} start`;
    // One whose work is all here may go then, as when its app fell silent while it went.
    if (holdsAll(when) && start !== "silent") expect(containerOf(one)?.running, when).toBe(false);
  }
  return { silent };
}

describe
  .skipIf(process.platform === "win32" || process.getuid?.() === 0)
  .each(Object.entries(CHANGES))(
  "a computer's first mate changes as %s, while a container holds work",
  (name, change) => {
    const here = worlds.get(name) as Map<string, ContainerWorld>;

    it("never deletes the container before its work is here, wherever its app stops answering", async () => {
      const counts = await inEach(here, async (kind, one) => {
        for (let answers = 0; ; answers++)
          if (!(await changeOnce(change, kind, one, answers)).silent) return answers;
      });
      expect(Math.min(...counts)).toBeGreaterThan(5);
    });

    it("keeps a container whose record no longer reads, and ends one that no record names", async () => {
      const one = here.get("both of these") as ContainerWorld;
      await changeOnce(change, "both of these", one, ANSWERS_ALL);
      const record = change.record(one);
      writeFileSync(record, readFileSync(record).subarray(0, 20));
      await change.start(one);
      expect(containerOf(one)?.running).toBe(false);
      renameSync(record, `${record}.gone`);
      await change.start(one);
      expect(containerOf(one)).toBeUndefined();
    });
  },
);

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a take-over that is undone",
  () => {
    it("puts the record of a container that stayed back beside its task, and says nothing of it", async () => {
      const one = worlds.get("one takes its work over")?.get("both of these") as ContainerWorld;
      one.start();
      const { steps } = await takeOver(answering(one, ANSWERS_ALL));
      expect(await toldOf(one)).toHaveLength(1);
      expect(undoHandOver(steps, madeSinceOf(one.homeData, MOVE), log)).toEqual([]);
      expect(await toldOf(one)).toEqual([]);
      expect(existsSync(join(one.record, "environment.json"))).toBe(true);
    });
  },
);

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a computer that is removed once its first mate came and left again",
  () => {
    /** One try of the removal, and what it says: each line of it on the container, which `status` says after it too. */
    const remove = async (one: ContainerWorld, answers: number, at: string) => {
      const { dataDir, resourcesDir, hostOf, container } = one;
      answering(one, answers);
      const result = await cleanUp({ dataDir, resourcesDir, background: null, hostOf });
      const naming = (lines: readonly string[]) => lines.filter((line) => line.includes(container));
      const said = naming(helperWords.cleanUpSaid(result));
      const containers = await containersKept(dataDir);
      expect(naming(helperStatus(dataDir, { containers })), at).toEqual(said);
      return { ...result, said: said.join("\n") };
    };
    const leftAgain = async (one: ContainerWorld, answers: number) => {
      one.start();
      await takeOver(answering(one, answers));
      const { silent } = one.app;
      setAsideRecord(one.homeData, "left-again");
      // The same task ran on there, in no container.
      const tasks = new PlacedTasks(one.dataDir, dirname(one.dir));
      tasks.ensure(TASK);
      tasks.writeState(TASK, { turn: 2, seq: 1, kept: 1, closed: false });
      const note = { name: "Mac Studio", reason: "removed", at: 1 } as const;
      new JoinedHome(one.dataDir, () => {}).leave(note, []);
      return { silent };
    };
    const here = () => worlds.get("one takes its work over") as Map<string, ContainerWorld>;

    it("finishes, and names each container that stays, wherever its app stopped answering", async () => {
      const counts = await inEach(here(), async (kind, one) => {
        const { files, holds } = WORK[kind] as HeldWork;
        for (let answers = 0; ; answers++) {
          const at = `${kind}, cut after ${answers}`;
          const { silent } = await leftAgain(one, answers);
          const unheard = await remove(one, 0, `${at}, silent`);
          expect(unheard.unremoved, at).toEqual([join(one.dataDir, "environments")]);
          if (containerOf(one)) expect(unheard.said, at).toContain(one.dir);

          const done = await remove(one, ANSWERS_ALL, at);
          expect(done.unremoved, at).toBeUndefined();
          expect(existsSync(join(one.dataDir, "tasks")), at).toBe(false);
          const stays = containerOf(one);
          expect(stays?.running, at).toBe(stays && false);
          expect(done.said.includes(one.container), at).toBe(stays !== undefined);
          expect(done.said.includes(one.dir), at).toBe(stays !== undefined);
          if (!silent && holds) expect(done.said, at).toContain(`so it stays: ${holds}.`);
          for (const [file, held] of Object.entries(files)) {
            const where = stays ? one.inContainer(file) : join(one.dir, file);
            expect(textAt(where, held !== null), at).toBe(held);
          }
          if (!silent) return answers;
        }
      });
      expect(Math.min(...counts)).toBeGreaterThan(5);
    });

    it("says what a container holds whose working copy is gone, and nothing of it once it is gone too", async () => {
      const one = here().get("both of these") as ContainerWorld;
      await leftAgain(one, ANSWERS_ALL);
      rmSync(one.dir, { recursive: true });
      const { unremoved, said } = await remove(one, ANSWERS_ALL, "its copy gone");
      expect(unremoved).toBeUndefined();
      expect(said).toContain("so it stays: tools/kit, closed.txt.");
      expect(said).not.toContain(one.dir);
      // The person ends it in its own app, and something else still keeps the note of the removal.
      one.computer().containers.delete(one.container);
      const other = join(dirname(one.dir), "t2");
      mkdirSync(other);
      writeFileSync(join(other, "mine.txt"), "mine\n");
      const { containers, kept, left } = await remove(one, ANSWERS_ALL, "ended by hand");
      expect(containers).toBeUndefined();
      expect([...kept, ...(left ?? [])]).toContain(other);
    });
  },
);

it("names every container that stays at a step-down, however many, beside each line on work that is only here", async () => {
  const one = worlds.get("its own steps down")?.get("both of these") as ContainerWorld;
  one.start();
  const record = JSON.parse(readFileSync(join(one.record, "environment.json"), "utf8"));
  const tasks = Array.from({ length: 25 }, (_, n) => `many-${n}`);
  for (const task of tasks) {
    mkdirSync(join(dirname(one.record), task));
    writeFileSync(
      join(dirname(one.record), task, "environment.json"),
      JSON.stringify({ ...record, id: `${task}-0000` }),
    );
  }
  const lines = Array.from({ length: 20 }, (_, n) => ({ task: `Ahead ${n}`, at: 1, text: "2" }));
  const kept: SteppedDown[] = [];
  const { dataDir: userData, resourcesDir, hostOf } = answering(one, 0);
  await endSteppedDownContainers({
    userData,
    resourcesDir,
    hostOf,
    steppedDown: { from: "Mac Studio", at: 2, since: 1, lines },
    keep: (each) => kept.push(steppedDownSchema.parse(each)),
    titleOf: (taskId) => taskId,
    log,
  });
  for (const each of kept) {
    expect(
      each.lines
        .slice(0, -lines.length)
        .map(({ task }) => task)
        .sort(),
    ).toEqual([TASK, ...tasks].sort());
    expect(each.lines.slice(-lines.length)).toEqual(lines);
  }
  expect(kept).toHaveLength(2);
});
