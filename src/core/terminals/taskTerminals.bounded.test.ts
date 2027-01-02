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
// restarts and lost links came in which order, and waits for none of them. Each
// close and each move says how many it ended on a computer as soon as they
// ended there, whatever still waits on another computer. And a task's terminal
// opens only in the folder that task works in on its own computer, never for
// work that runs in a container, a guest or a cloud sandbox. Every case runs on
// the real terminals, file and task lookup.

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
  /** Computers out of reach now. */
  const away = new Set<string>();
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
        inReach: (computer: string) => !away.has(computer),
        onWorkDevice: (hear: typeof contact) => {
          contact = hear;
          return () => {};
        },
        ask: async (computer: string, channel: string, [ask]: [Shell | string]) => {
          if (away.has(computer)) throw new Error("out of reach");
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
    for (const deviceId of [BOX, SHED])
      if (!away.has(deviceId)) contact({ deviceId, contact: "in-reach" });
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
    away,
    up: () => {
      away.clear();
      reached();
    },
    restart: async () => {
      app.dispose();
      app = await startApp();
      reached();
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
  let now = at;
  const away = new Set<string>();
  let closed = false;
  let asked: string | undefined;
  for (const step of before) {
    if (step === "link down") away.add(now);
    if (step === "lose" && asked) away.add(asked);
    if (step === "link up") away.clear();
    if (step === "move") now = now === BOX ? SHED : BOX;
    if (step === "close" || step === "close at quit") closed = true;
    if (step === "reopen") closed = false;
    if (step === "ask") asked = now;
    if (step === "answer" || step === "lose") asked = undefined;
  }
  const there = at !== TERMINAL_HOME_ID;
  const reached = !away.has(now);
  return STEPS.filter((step) => {
    if (step === "open") return !closed && reached && !asked;
    if (step === "open elsewhere") return !away.has(at) && !asked && !before.includes(step);
    if (step === "ask") return !closed && reached && !asked;
    if (step === "answer") return asked !== undefined;
    if (step === "lose") return asked !== undefined && there;
    if (step === "close") return !closed;
    if (step === "close at quit") return !closed && !asked;
    if (step === "reopen") return closed;
    if (step === "move") return there && !closed;
    if (step === "link down") return there && reached && !asked;
    if (step === "link up") return away.size > 0;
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
  /** What Activity should say: one line for each close or move and each computer it left, once its terminals there ended. */
  const lines: { computer: string; count: number; moved: boolean; said: boolean }[] = [];
  const leaves = () => {
    for (const [run, computer] of known) {
      const closed = task.status === "done";
      if (gone.has(run) || doomed.has(run) || (!closed && now() === computer)) continue;
      doomed.add(run);
      const line = lines.find(
        (each) => !each.said && each.computer === computer && each.moved === !closed,
      );
      if (line) line.count++;
      else lines.push({ computer, count: 1, moved: !closed, said: false });
    }
  };
  const hears = (run: string, on: string) => {
    known.set(run, on);
    leaves();
  };
  /** The computers in reach name each shell whose answer was lost, and end what was to end there. */
  const caughtUp = () => {
    for (const [run, on] of lost) {
      if (w.away.has(on)) continue;
      lost.delete(run);
      hears(run, on);
    }
    for (const line of lines) line.said ||= !w.away.has(line.computer);
    const spoken = w.events.flatMap((event) =>
      event.type === "task_terminals_ended"
        ? [`${event.computer} ${event.count} ${event.moved ? "moved" : "closed"}`]
        : [],
    );
    const due = lines
      .filter((line) => line.said)
      .map(
        ({ computer, count, moved }) =>
          `${computer === TERMINAL_HOME_ID ? "home" : computer} ${count} ${moved ? "moved" : "closed"}`,
      );
    expect(spoken.sort(), `${said} (after ${count})`).toEqual(due.sort());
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
      w.away.add(asking.on);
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
    } else if (step === "link down") w.away.add(now());
    else if (step === "link up") w.up();
    else if (step === "restart") {
      await w.restart();
      if (at === TERMINAL_HOME_ID) for (const each of w.ran) if (!doomed.has(each)) gone.add(each);
    }
    await settle();
    caughtUp();
  }
  w.up();
  await settle();
  caughtUp();
  const opened = [...known.keys(), ...(steps.includes("open elsewhere") ? ["other"] : [])];
  expect(w.alive(), said).toEqual(
    opened.filter((each) => !doomed.has(each) && !gone.has(each)).sort(),
  );
  // The task's record names each that opened there.
  expect(new Set(w.notes).size, said).toBe(w.notes.length);
  expect(w.told.length, said).toBe(w.notes.length);
  w.app().dispose();
}

it.each([
  [TERMINAL_HOME_ID, 1353],
  [BOX, 5772],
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

it("opens a task's terminal only in the folder it works in on its own computer, in every state of the task", async () => {
  const either = [false, true];
  let tried = 0;
  for (const kind of ["work", "question"])
    for (const started of either)
      for (const status of ["open", "active", "done", "dropped"])
        for (const at of [TERMINAL_HOME_ID, BOX])
          for (const reader of either)
            for (const [worktreeDir, repoDir, in_place, folder] of [
              [copyAt(at, "t1"), "/srv/shop", undefined, copyAt(at, "t1")],
              // Work in a project's own folder, a repair above its missing folder, and the personal workspace.
              ["", "/srv/shop", { folder: true }, "/srv/shop"],
              ["", "/srv/shop", { cause: "missing" }, "/srv/shop"],
              ["", "/srv/shop", { cause: "missing", started_in: "/srv" }, "/srv"],
              ["", "/srv/own", undefined, "/srv/own"],
              ["", "", undefined, ""],
            ] as const)
              for (const runsIn of [null, "docker", "lima", "cloud"]) {
                tried++;
                const task = {
                  id: "t1",
                  key: "SHOP-1",
                  title: "Fix the till",
                  kind,
                  status,
                  repoDir,
                  worktreeDir: at === TERMINAL_HOME_ID ? worktreeDir : "",
                  ...(started ? { startedAt: 1 } : {}),
                  ...(at === BOX ? { deviceId: BOX } : {}),
                  shape: {
                    ...(reader ? { unsafe_data_reader: true } : {}),
                    ...(in_place ? { in_place } : {}),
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
                // Another computer keeps each task's copy itself.
                const there = at === BOX ? copyAt(at, "t1") : folder;
                const live = status === "open" || status === "active";
                const opens =
                  kind === "work" && started && live && !reader && !runsIn && there !== "";
                expect(answer.opened, said).toBe(opens);
                const shells = [...w.shells].flatMap(([computer, held]) =>
                  [...held.values()].map((shell) => [computer, shell.folder]),
                );
                expect(shells, said).toEqual(opens ? [[at, there]] : []);
                w.app().dispose();
              }
  expect(tried).toBe(2 * 2 * 4 * 2 * 2 * 6 * 4);
});
