import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type { PersonTerminal, TerminalPlace } from "@shared/personTerminals";
import type { TaskBoard, TaskDetail, TaskView } from "@shared/tasks";
import { TERMINAL_HOME_ID } from "@shared/terminalStep";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * A terminal in a task's working copy, as the window draws it
 * (docs/terminals.md, "In a task's working copy"): what each answer of the
 * first mate's computer puts on the stage, and what the record's Info tab
 * offers. The shell itself is `tests/e2e/task-terminal.spec.ts`'s.
 */

const TASK = "summary-tags-crew";
const COPY = { computer: TERMINAL_HOME_ID, name: "Studio", folder: "/work/summary-tags-crew" };
const KEY = "HAR-1";
const TITLE = "Match approved raw-SQL calls by function, not line";
const OLDER_HOME: ThisMac = {
  role: "view",
  deviceId: "dev-air",
  name: "Studio",
  address: "192.0.2.4:4710",
  joinedAt: 1_798_000_000_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: 1_798_000_000_000,
  caughtUp: 0,
};
const PLACES: TerminalPlace[] = [
  {
    computer: TERMINAL_HOME_ID,
    name: "Studio",
    here: true,
    projects: [],
    tasks: [
      { id: "boxed", key: "HAR-2", title: "Try it in a container", runsIn: "Docker" },
      { id: TASK, key: KEY, title: TITLE, folder: COPY.folder },
    ],
  },
];

let bridge: FakeBridge;
let board: TaskBoard;
let held: PersonTerminal[];
/** Every key that reached a shell, and which. */
const typed: [string, string][] = [];
let copy: TaskDetail["workingCopy"];
/** Whether the places were drawn since the test began, which a press for a task's terminal never does. */
let placesDrawn: boolean;

const shell = async () => (await import("../../src/renderer/src/app/store")).useShellStore;
const openTaskTerminal = async (task: string) =>
  (await import("../../src/renderer/src/terminals/personTerminals")).openTaskTerminal(task);

beforeAll(async () => {
  const home = subscribed(await seededHome({ tags: [] }));
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home answers its task's record");
  board = home["inf:tasks:board"] as TaskBoard;
  bridge = fakeBridge(home);
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(id)),
    ...(copy ? { workingCopy: copy } : {}),
  }));
  bridge.answer("inf:terminal:places", { places: PLACES });
  bridge.answer("inf:terminal:list", () => ({ terminals: held }));
  bridge.answer("inf:terminal:resize", { ok: true });
  bridge.answer("inf:terminal:read", () => new Promise<never>(() => {}));
  held = [];
  bridge.answer("inf:terminal:type", ({ run, data }) => {
    typed.push([run, data]);
    return { ok: true };
  });
  await openSize();
  await openWindow(bridge);
  (await shell()).setState({ privateDetailsShown: true });
  new MutationObserver(() => {
    placesDrawn ||= drawn("[data-terminal-places]") !== null;
  }).observe(document.body, { childList: true, subtree: true });
});

/** The asks for a task's terminal since the test began. */
const asks = () => bridge.requests("inf:terminal:open-task").slice(before);
let before = 0;

/** The home's answer: a shell in the task's copy. */
function opens({ run, task }: { run: string; task: string }) {
  const terminal: PersonTerminal = {
    run,
    ...COPY,
    home: false,
    shell: "zsh",
    startedAt: 1_798_000_000_000 + held.length,
    task: { id: task, key: KEY, title: TITLE },
  };
  held = [...held, terminal];
  return { opened: true as const, terminal };
}

beforeEach(async () => {
  held = [];
  copy = COPY;
  before = bridge.requests("inf:terminal:open-task").length;
  typed.length = 0;
  bridge.answer("inf:terminal:read", () => new Promise<never>(() => {}));
  bridge.answer("inf:terminal:open-task", opens);
  const { closeTerminals, closeTaskRecord } = (await shell()).getState();
  closeTerminals();
  closeTaskRecord(TASK);
  await expect.poll(() => drawn("[data-terminals]") ?? record()).toBeNull();
  const { readTerminals } = await import("../../src/renderer/src/terminals/personTerminals");
  await readTerminals();
  placesDrawn = false;
});

const drawn = (selector: string) => document.querySelector<HTMLElement>(selector);
const record = () => drawn(`[data-task-record="${TASK}"]`);
const inRecord = (selector: string) => record()?.querySelector<HTMLElement>(selector) ?? null;

/** A card still arriving takes no focus, and the record waits a while for its body's frame, which draws nothing here. */
async function pressReturnOn(control: () => HTMLElement | null): Promise<void> {
  await expect
    .poll(
      () => {
        control()?.focus();
        return control() !== null && document.activeElement === control();
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await userEvent.keyboard("{Enter}");
}

test("the record's Working copy row opens the one terminal there, which names the task and leads back to it", async () => {
  (await shell()).getState().openRecord(TASK);
  await expect
    .poll(() => inRecord("[data-task-fact='working-copy']")?.textContent)
    .toContain(COPY.folder);
  const button = () => inRecord("[data-record-terminal]");
  expect(button()?.textContent).toBe(m.recordTerminalOpenHere());
  expect(inRecord("[data-record-terminal-open]")).toBeNull();

  await pressReturnOn(button);
  await expect.poll(() => drawn("[data-terminal-shown]")).not.toBeNull();
  await expect
    .poll(() => drawn("[data-terminal-shown]")?.contains(document.activeElement))
    .toBe(true);
  expect(placesDrawn).toBe(false);
  expect(drawn('[role="tab"][data-terminal-tab]')?.textContent).toBe(`${KEY} ${TITLE}`);

  await pressReturnOn(() => drawn("[data-terminal-task]"));
  await expect.poll(() => button()?.textContent).toBe(m.recordTerminalShow());
  expect(inRecord("[data-record-terminal-open]")?.textContent).toBe(m.recordTerminalIsOpen());

  await pressReturnOn(button);
  await expect.poll(() => drawn("[data-terminal-shown]")).not.toBeNull();
  expect(asks()).toHaveLength(1);
});

test("work that runs in something else, or on a computer not heard from, says so and offers no terminal", async () => {
  const { folder: _folder, ...away } = COPY;
  for (const [now, words] of [
    [{ ...away, runsIn: "Docker" }, m.terminalTaskRunsIn({ task: KEY, where: "Docker" })],
    [away, m.devicesRemoteOutOfReach({ name: "Studio" })],
  ] as const) {
    copy = now;
    (await shell()).getState().closeTaskRecord(TASK);
    await expect.poll(record).toBeNull();
    (await shell()).getState().openRecord(TASK);
    await expect.poll(() => inRecord("[data-record-terminal-none]")?.textContent).toBe(words);
    expect(inRecord("[data-record-terminal]")).toBeNull();
  }
});

test("a refusal shows over the places, whose rows open a task's copy and say why one cannot", async () => {
  const words = m.terminalTaskRunsIn({ task: "HAR-2", where: "Docker" });
  bridge.answer("inf:terminal:open-task", { opened: false, words });
  await openTaskTerminal("boxed");
  await expect.poll(() => drawn("[data-terminal-refusal]")?.textContent).toBe(words);
  const row = (task: string) => drawn(`[data-terminal-place-task="${task}"]`);
  await expect.poll(() => row("boxed")?.textContent).toBe(words);
  expect(row("boxed")?.getAttribute("aria-disabled")).toBe("true");
  expect(row(TASK)?.textContent).toContain(COPY.folder);

  // The arrows pass over the row that opens nothing.
  await expect
    .poll(() => drawn("[data-terminal-places]")?.contains(document.activeElement))
    .toBe(true);
  await userEvent.keyboard("{ArrowDown}");
  expect(row(TASK)?.getAttribute("aria-selected")).toBe("true");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => asks().map(([ask]) => ask.task)).toEqual(["boxed", TASK]);
});

test("a terminal whose service went away is open no more: the row offers a new one and the key opens it", async () => {
  await openTaskTerminal(TASK);
  const shown = () => drawn("[data-terminal-shown]");
  await expect.poll(shown).not.toBeNull();
  const first = shown()?.dataset.terminalShown;
  const { chooseTerminal, endTerminal, terminalGone } = await import(
    "../../src/renderer/src/terminals/personTerminals"
  );
  terminalGone(first ?? "");
  await expect.poll(() => shown()?.dataset.terminalState).toBe("gone");

  (await shell()).getState().openRecord(TASK);
  await expect
    .poll(() => inRecord("[data-record-terminal]")?.textContent)
    .toBe(m.recordTerminalOpenHere());
  expect(inRecord("[data-record-terminal-open]")).toBeNull();
  await openTaskTerminal(TASK);
  await expect.poll(() => shown()?.dataset.terminalState).toBe("open");
  expect(shown()?.dataset.terminalShown).not.toBe(first);
  // The dead one keeps its tab.
  const tabs = () => document.querySelectorAll('[role="tab"][data-terminal-tab]').length;
  expect(tabs()).toBe(2);
  expect(asks()).toHaveLength(2);
  held = held.filter(({ run }) => run !== first);
  chooseTerminal(first ?? "");
  await endTerminal();
  await expect.poll(tabs).toBe(1);
});

test("a press that joins one still on its way puts up the places once the task proves to have no copy", async () => {
  let answer: () => void = () => {};
  bridge.answer(
    "inf:terminal:open-task",
    () =>
      new Promise((go) => {
        answer = () => go({ opened: false, noCopy: true });
      }),
  );
  const first = openTaskTerminal(TASK);
  await expect.poll(() => asks().length).toBe(1);
  (await shell()).getState().closeTerminals();
  const again = openTaskTerminal(TASK);
  await expect.poll(() => drawn("[data-terminal-opening]")).not.toBeNull();
  // The second press has read the list and joined the first.
  await new Promise((done) => setTimeout(done, 50));
  answer();
  await Promise.all([first, again]);
  await expect.poll(() => drawn("[data-terminal-places]")).not.toBeNull();
  expect(drawn("[data-terminal-opening]")).toBeNull();
  expect(asks()).toHaveLength(1);
});

test("keys typed while the shell starts reach nothing, and the terminal has the keyboard once it opens", async () => {
  bridge.answer("inf:terminal:read", (ask) => ({
    state: "open",
    snapshot: false,
    from: ask.after,
    to: ask.after,
    data: "",
    cols: ask.cols,
    rows: ask.rows,
  }));
  (await shell()).getState().openRecord(TASK);
  await expect.poll(() => inRecord("[data-record-terminal]")).not.toBeNull();
  let start: () => void = () => {};
  bridge.answer(
    "inf:terminal:open-task",
    (ask) =>
      new Promise((go) => {
        start = () => go(opens(ask));
      }),
  );
  const fields = () =>
    [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("textarea, input")].map(
      ({ value }) => value,
    );
  const empty = fields();
  await pressReturnOn(() => inRecord("[data-record-terminal]"));
  await expect.poll(() => asks().length).toBe(1);
  // A key nothing held back would run the window's own plain keys.
  const loose: string[] = [];
  const hear = (event: KeyboardEvent) => void (event.defaultPrevented || loose.push(event.key));
  window.addEventListener("keydown", hear);
  await userEvent.keyboard("lost{Enter}");
  window.removeEventListener("keydown", hear);
  expect(loose).toEqual([]);
  expect(drawn("[data-terminal-opening]")).not.toBeNull();
  expect(fields()).toEqual(empty);
  expect(bridge.requests("inf:converse")).toHaveLength(0);

  start();
  await expect
    .poll(() => drawn("[data-terminal-shown]")?.contains(document.activeElement))
    .toBe(true);
  await userEvent.keyboard("k");
  await expect.poll(() => typed.map(([, data]) => data)).toEqual(["k"]);
});

test("a task that closes while the places are up has them read again", async () => {
  let latest = board;
  const taskReads = (change: Partial<TaskView>) => {
    latest = {
      ...latest,
      seq: latest.seq + 1,
      tasks: latest.tasks.map((task) => (task.id === TASK ? { ...task, ...change } : task)),
    };
    bridge.push("inf:tasks", latest);
  };
  const reads = () => bridge.requests("inf:terminal:places").length;
  taskReads({ status: "active", startedAt: 1_798_000_000_000 });
  const { pickPlace } = await import("../../src/renderer/src/terminals/personTerminals");
  await pickPlace();
  await expect.poll(() => drawn(`[data-terminal-place-task="${TASK}"]`)).not.toBeNull();
  await new Promise((done) => setTimeout(done, 100));
  // Drawn as closed at the press, before the home has closed it, and then as the home closed it.
  for (const closedAt of [1_798_000_001_000, 1_798_000_001_200]) {
    const earlier = reads();
    taskReads({ status: "done", closedReason: "finished", closedAt });
    await expect.poll(reads).toBe(earlier + 1);
  }
});

test("a task with no working copy, and a home from before this, open the places as with no task shown", async () => {
  bridge.answer("inf:terminal:open-task", { opened: false, noCopy: true });
  await openTaskTerminal(TASK);
  await expect.poll(() => drawn("[data-terminal-places]")).not.toBeNull();
  expect(drawn("[data-terminal-refusal]")).toBeNull();
  expect(asks()).toHaveLength(1);
  (await shell()).getState().closeTerminals();
  await expect.poll(() => drawn("[data-terminals]")).toBeNull();

  // Nothing after this test: the window stays a view of that home.
  bridge.push("inf:devices:this-mac", OLDER_HOME);
  await expect.poll(async () => (await shell()).getState().thisMac?.role).toBe("view");
  await openTaskTerminal(TASK);
  await expect.poll(() => drawn("[data-terminal-places]")).not.toBeNull();
  expect(asks()).toHaveLength(1);
});
