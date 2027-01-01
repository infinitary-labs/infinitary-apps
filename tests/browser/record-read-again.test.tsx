import { macBookResourcesView } from "@shared/macBookResourceReading";
import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import type { ComputerResourcesView } from "@shared/resources";
import type { TaskDetail } from "@shared/tasks";
import type { ThisMac } from "@shared/thisMac";
import { beforeAll, expect, onTestFinished, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { APP_WINDOW, openSize, openWindow } from "./window";

/**
 * A task's record in a window whose first mate works on another computer.
 * One whose read the link refused
 * (issue #1487: its header read Loading for good, and a board push or
 * opening it again was the only way on). The header says the record could
 * not be read, with Try again, and the record comes by itself once the link
 * is back. One whose details are on their way is open already (issue #2441,
 * "opening tasks in the side panel, should not wait for a round trip").
 */

const controlling = (contact: "in-reach" | "lost", linkBack?: number): ThisMac => ({
  role: "view",
  name: "Mac mini",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact,
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
  ...(linkBack ? { linkBack } : {}),
});

/** The MacBook's real reading, with its programs read, `taskId`'s three among them and its suite in the load line. */
const running = (taskId?: string): ComputerResourcesView => ({
  computers: macBookResourcesView.computers.map((computer) =>
    computer.reading.status === "fresh"
      ? {
          ...computer,
          reading: {
            ...computer.reading,
            observation: {
              ...computer.reading.observation,
              processes: {
                status: "sampled",
                processCount: 611,
                tasks: taskId
                  ? [{ taskId, cpuCores: 1.64, residentBytes: 734_003_200, processCount: 3 }]
                  : [],
                other: { cpuCores: 1.2, residentBytes: 9_663_676_416, processCount: 608 },
              },
            },
          },
          load: {
            status: "fresh",
            runs: taskId
              ? [
                  {
                    id: "0e8f8a52-6f0e-4b7e-9d0a-5b1f6f0c2d11",
                    taskId,
                    demand: { cpu: 4, memoryBytes: 6_442_450_944 },
                    state: "running",
                    ahead: 0,
                  },
                ]
              : [],
          },
        }
      : computer,
  ),
});
const NOTHING_RUNS = running();
/** A computer the first mate has not read yet. */
const UNREAD: ComputerResourcesView = {
  computers: [
    { computerId: null, label: "Mac mini", reading: { status: "unknown", reason: "missing" } },
  ],
};

/** The record under test: one opened earlier stays in the page behind it. */
let opened = "";
const inRecord = <T extends HTMLElement>(slot: string) =>
  document.querySelector<T>(`[data-task-record="${opened}"] [data-record-${slot}]`);
const words = (slot: string) => inRecord(slot)?.textContent;
const tryAgain = () => inRecord<HTMLButtonElement>("read-again");

let bridge: FakeBridge;
/** Whether the link carries a record's read now, and how many it was asked. */
let carries = true;
let asked = 0;
/** Settles when the link brings the record reads it is carrying. */
let brought = Promise.resolve();
/** The tasks whose records the window asked for. */
const recordsAsked = new Set<unknown>();
/** The key the home gave a task. */
let keyOf: (taskId: string) => Promise<string>;

beforeAll(async () => {
  const home = subscribed(await seededHome());
  bridge = fakeBridge(home);
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("the seeded home answers its tasks' records");
  bridge.answer("inf:devices:this-mac", controlling("in-reach"));
  keyOf = async (taskId) => ((await detailOf(taskId)) as TaskDetail).key;
  bridge.answer("inf:tasks:detail", (...request) => {
    asked += 1;
    recordsAsked.add(request[0]);
    if (carries) return brought.then(() => detailOf(...request));
    return Promise.reject(new Error("The connection to the other Mac went mid-request."));
  });
  await openSize();
  await openWindow(bridge);
});

async function openRefused(taskId: string, view?: "activity"): Promise<void> {
  carries = false;
  opened = taskId;
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openRecord(taskId, undefined, view);
  await expect.poll(() => words("unread")).toBe("This record could not be read.");
  expect(words("status")).toBe("Not loaded");
}

/** Reaches Try again with Tab, as a person with no pointer does, and presses it. */
async function pressFromKeyboard(): Promise<void> {
  for (let stops = 0; document.activeElement !== tryAgain(); stops += 1) {
    if (stops > 40) throw new Error("Tab never reached Try again");
    await userEvent.tab();
  }
  await userEvent.keyboard("{Enter}");
}

test("a refused record is read again by Try again, from the keyboard, as often as it is pressed", async () => {
  await openRefused("chart-harbour");

  const before = asked;
  document.querySelector<HTMLElement>("[data-stage]")?.focus();
  await pressFromKeyboard();
  await expect.poll(() => asked).toBeGreaterThan(before);
  // Refused again, it is pressed again from where the window put the focus the pending button lost.
  await expect.poll(() => tryAgain()?.disabled).toBe(false);
  expect(words("status")).toBe("Not loaded");

  carries = true;
  await pressFromKeyboard();
  await expect.poll(() => words("unread")).toBeUndefined();
  expect(words("title")).toBe("Chart the harbour");
  expect(words("goal")).toContain("Chart it before the spring tide.");
  expect(tryAgain()).toBeNull();
});

test("a refused record is read by itself once the link is back, with nothing else changed", async () => {
  await openRefused("sound-channel");
  bridge.push("inf:devices:this-mac", controlling("lost"));

  carries = true;
  bridge.push("inf:devices:this-mac", controlling("in-reach", 1));
  await expect.poll(() => words("unread")).toBeUndefined();
  expect(words("title")).toBe("Sound the channel");
  expect(words("goal")).toContain("Note the depth at each buoy.");
});

// Intent: INF-17245, an open page stops having whole records built that it does not show: a part's
// page shows its parent's key alone, which the part's own record carries.
test("a part's page names its parent without reading the parent's record", async () => {
  carries = true;
  opened = "mark-shoals";
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openRecord(opened);
  await expect.poll(() => inRecord("fact=parent")?.textContent).toBe(await keyOf("survey-coast"));
  expect(recordsAsked).toContain("mark-shoals");
  expect(recordsAsked).not.toContain("survey-coast");
});

/** What the stage shows of the record under test: nothing until it is in sight. */
const drawn = () => {
  const entry = document.querySelector<HTMLElement>('[data-stage-entry="shown"]');
  const record = entry?.querySelector(`[data-task-record="${opened}"]`);
  if (!entry || !record || getComputedStyle(entry).opacity === "0") return "nothing";
  return record.querySelector("[data-record-skeleton]") ? "a skeleton" : "its details";
};

/**
 * Which came first since the marks were cleared: a record that was ready is
 * `stage:drawn` and then `stage:visible`, and one the stage only stopped
 * waiting for is visible undrawn (docs/renderer.md, "Timing marks").
 */
const FIRST = ["stage:drawn", "stage:visible"];
const cameFirst = () =>
  performance.getEntriesByType("mark").find(({ name }) => FIRST.includes(name))?.name;
const openAnew = async (view?: "activity" | "cards") => {
  for (const name of FIRST) performance.clearMarks(name);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openRecord(opened, undefined, view);
};

/** Settles once the window holds the details of the record under test, and has had two frames to draw them. */
async function detailsHere(): Promise<void> {
  const { appReadExecutor } = await import("../../src/renderer/src/plugins/reads/appExecutor");
  await new Promise<void>((resolve) => {
    appReadExecutor().subscribe(
      "tasks.detail",
      { id: opened },
      { onValue: () => resolve(), onError: () => {} },
    );
  });
  for (const _ of [1, 2]) await new Promise((frame) => requestAnimationFrame(frame));
}

// What sets two facts apart belongs to the cells' own words, so these name only the facts, in order.
const USE_FACTS = /^This computer\W+1\.64 processors\W+700\.0 MB resident\W+3 processes$/;
const RUN_FACTS = /^Running on \W?Mac mini\W+4 processors\W+6\.00 GB declared$/;
const cell = (name: "resource-use" | "load") =>
  document.querySelector<HTMLElement>(`[data-task-record="${opened}"] [data-task-${name}]`);

/** Takes every record away, so the next one opens on an empty stage and only its own height is in play. */
async function emptyStage(): Promise<void> {
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  for (const taskId of recordsAsked) useShellStore.getState().closeTaskRecord(taskId as string);
  await expect.poll(() => document.querySelector("[data-stage-entry]")).toBeNull();
}
/** Keeps the next record's details from arriving until the answer is called. */
function holdDetails(): () => void {
  let bring = () => {};
  brought = new Promise((resolve) => {
    bring = resolve;
  });
  return () => bring();
}

const shell = () => document.querySelector<HTMLElement>("[data-card-presentation]");
const cardBody = () =>
  document.querySelector<HTMLElement>(`[data-task-record="${opened}"] [data-card-body]`);
/** How much of the record lies past the card's edge, for its scroller to reach. */
const pastEdge = () => {
  const body = cardBody();
  return body ? body.scrollHeight - body.clientHeight : 0;
};
const settled = async () => {
  const { stageAtRest } = await import("./stack");
  await stageAtRest();
};

/** Every height the card has and all the record shows, by the frame, from now until the answer is called. */
function watchCard(): () => { heights: number[]; shows: string[] } {
  const heights: number[] = [];
  const shows: string[] = [];
  let watching = true;
  const look = () => {
    const height = shell()?.offsetHeight ?? 0;
    if (heights.at(-1) !== height) heights.push(height);
    const show = words("unread") ? "could not be read" : drawn();
    if (shows.at(-1) !== show) shows.push(show);
    if (watching) requestAnimationFrame(look);
  };
  look();
  return () => {
    watching = false;
    return { heights, shows };
  };
}

/**
 * What the page of the record's frame tells the window as it draws at `height`, which the shell's
 * scheme, serving none here, never does. A page reports its size before it counts as drawn too, and
 * can be taller then, as with its words not yet in the app's font.
 */
async function drawBody(height: number): Promise<void> {
  const size = { type: "resize", width: 640, height };
  await sayFromBody([{ type: "ready" }, { ...size, height: height + 60, initialized: false }]);
  for (const _ of [1, 2, 3]) await new Promise((frame) => requestAnimationFrame(frame));
  await sayFromBody([{ ...size, initialized: true }]);
}
/** A person's press on one of the page's own rows, which leaves `open` open and the page at `height`. */
const pressBodyRow = (open: string[], height: number) =>
  sayFromBody([
    { type: "request", id: 1, verb: "action", action: "record-sections", value: { open } },
    { type: "resize", width: 640, height, initialized: true, live: true },
  ]);
/** Gives the page a row with a Tab stop, as its Cards and Activity lines and More are. */
async function putBodyRow(): Promise<void> {
  const frame = () => inRecord("body")?.querySelector("iframe");
  await expect.poll(() => frame()?.title).toBeTruthy();
  await commands.evaluateInFrame(
    { title: frame()?.title as string },
    `() => document.body.append(document.createElement("button"))`,
  );
}
/** Whether Tab lands in the page on its way from the record's own tabs to past the record. */
async function tabReachesBody(): Promise<boolean> {
  const record = document.querySelector<HTMLElement>(`[data-task-record="${opened}"]`);
  record?.querySelector<HTMLElement>("[data-task-tab]")?.focus();
  if (!record?.contains(document.activeElement)) throw new Error("the record's tabs take no focus");
  while (record.contains(document.activeElement)) {
    if (document.activeElement?.closest("[data-record-body]")) return true;
    await userEvent.tab();
  }
  return false;
}
async function sayFromBody(messages: Record<string, unknown>[]): Promise<void> {
  const frame = () => inRecord("body")?.querySelector("iframe");
  await expect.poll(() => frame()?.title).toBeTruthy();
  await commands.evaluateInFrame(
    { title: frame()?.title as string },
    `(said) => { for (const message of said) parent.postMessage(message, "*"); }`,
    messages.map((message) => ({
      fm: FRAME_BRIDGE_VERSION,
      document: `${opened}-page`,
      ...message,
    })),
  );
}

test("a record opens before its details arrive, with what the Tasks list says of the task", async () => {
  carries = true;
  const bring = holdDetails();
  opened = "survey-coast";
  await openAnew();
  await expect.poll(drawn).toBe("a skeleton");
  expect(cameFirst()).toBe("stage:drawn");
  expect(words("title")).toBe("Survey the coast");
  expect(words("key")).toBe(await keyOf(opened));
  expect(words("status")).toBe("Starting");

  bring();
  await expect.poll(() => words("goal")).toContain("Chart the coast from the cape.");
  expect(drawn()).toBe("its details");
});

// Intent: #3286's review, "a record whose details never come, since the connection dropped: it must
// say so, and not stay a placeholder".
test("a record whose link goes while its details are on their way says so, and keeps its name", async () => {
  carries = true;
  let drop = () => {};
  brought = new Promise((_, reject) => {
    drop = () => reject(new Error("The connection to the other Mac went mid-request."));
  });
  opened = "light-beacon";
  await openAnew();
  await expect.poll(drawn).toBe("a skeleton");

  drop();
  await expect.poll(() => words("unread")).toBe("This record could not be read.");
  expect(words("status")).toBe("Not loaded");
  expect(tryAgain()).not.toBeNull();
  expect(inRecord("skeleton")).toBeNull();
  expect(words("title")).toBe("Light the beacon");
  expect(words("key")).toBe(await keyOf(opened));
});

// Intent: #3286's review, "nothing may move away under a press": the status and the failed read's
// line stand before the key, and both change as the record is read.
test("a press held on a record's key keeps it under the pointer while the record is read again", async () => {
  await openRefused("mend-nets");
  const key = inRecord("key")?.querySelector<HTMLElement>("[data-task-key]");
  if (!key) throw new Error("the record does not show its key");
  const place = () => key.getBoundingClientRect().toJSON();
  const pressed = place();
  key.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));

  carries = true;
  brought = Promise.resolve();
  bridge.push("inf:devices:this-mac", controlling("in-reach", 2));
  await detailsHere();
  expect(place()).toEqual(pressed);

  key.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  await expect.poll(() => words("goal")).toContain("Mend each net by the first herring.");
  expect(words("unread")).toBeUndefined();
  expect(place()).not.toEqual(pressed);
});

// Intent: #3286's reviews, "on Cards and Activity the frame is the whole body, so keep the bars until it
// has drawn", "let the record change its size once, not twice", and a skeleton is never for good. Tab
// matches what is in sight (docs/keyboard.md), so it passes over rows the page holds and has yet to draw.
test("a record on Activity keeps its skeleton for its body, no longer than the stage waits, and its height until the body draws", async () => {
  await emptyStage();
  carries = true;
  const bring = holdDetails();
  opened = "stow-sails";
  await openAnew("activity");
  await expect.poll(drawn).toBe("a skeleton");
  await settled();
  const seen = watchCard();
  bring();
  await detailsHere();
  expect(drawn()).toBe("a skeleton");
  // The link goes as every read is asked anew, which takes nothing from the details already here.
  carries = false;
  const before = asked;
  const { resyncReads } = await import("../../src/renderer/src/plugins/reads/resync");
  resyncReads();
  await expect.poll(() => asked).toBeGreaterThan(before);
  const { HOLD_LIMIT_MS } = await import("../../src/renderer/src/app/stage/CardLayer");
  await expect.poll(drawn, { timeout: HOLD_LIMIT_MS * 2 }).toBe("its details");
  await settled();
  await putBodyRow();
  expect(await tabReachesBody(), "no row takes the keyboard while none is in sight").toBe(false);

  await drawBody(240);
  await expect.poll(() => inRecord("body")?.offsetHeight).toBe(240);
  await settled();
  expect(await tabReachesBody()).toBe(true);
  expect(pastEdge()).toBeLessThanOrEqual(1);
  const { heights, shows } = seen();
  expect(heights, "the skeleton's height, then the one that shows the body").toHaveLength(2);
  expect(shows).toEqual(["a skeleton", "its details"]);
});

// Intent: #3286's review, "let the record change its size once, not twice", where More was left open:
// the facts stand above the page, so the card takes their height as they show and a page drawn later scrolls.
test("a record whose open More draws past its time keeps the height its facts gave it, until a row is pressed", async () => {
  await emptyStage();
  const { recordOpenSections } = await import("../../src/renderer/src/cards/cardReadingPlace");
  carries = true;
  const bring = holdDetails();
  opened = "tar-hull";
  recordOpenSections.set(opened, ["details"]);
  await openAnew();
  await expect.poll(drawn).toBe("a skeleton");
  await settled();
  const seen = watchCard();
  bring();
  const { HOLD_LIMIT_MS } = await import("../../src/renderer/src/app/stage/CardLayer");
  await expect.poll(drawn, { timeout: HOLD_LIMIT_MS * 2 }).toBe("its details");
  await settled();
  expect(pastEdge()).toBeLessThanOrEqual(1);

  await drawBody(100);
  await expect.poll(() => inRecord("body")?.offsetHeight).toBe(100);
  await settled();
  expect(pastEdge(), "the page is there to scroll to").toBeGreaterThan(60);
  expect(seen().heights, "the skeleton's height, then the facts'").toHaveLength(2);

  const before = shell()?.offsetHeight ?? 0;
  await pressBodyRow(["details", "knowledge"], 120);
  await expect.poll(() => shell()?.offsetHeight).toBeGreaterThan(before);
  expect(pastEdge()).toBeLessThanOrEqual(1);
});

// Intent: #3286's reviews, "it must say so, and not stay a placeholder" and "let the record change its size
// once": once a record could not be read, that stands until its details can take its place, whichever of the
// answer, the page and the end of the stage's wait comes first. The page of the failed read drew its own failure.
test.for([
  { page: "in time", taskId: "splice-lines", waits: false, link: 3 },
  { page: "past the stage's wait", taskId: "fell-spars", waits: true, link: 4 },
])(
  "a record on Activity that comes back says it could not be read until its body has drawn, $page",
  async ({ taskId, waits, link }) => {
    await emptyStage();
    await openRefused(taskId, "activity");
    await drawBody(60);
    await settled();
    const seen = watchCard();
    carries = true;
    brought = Promise.resolve();
    bridge.push("inf:devices:this-mac", controlling("in-reach", link));
    await detailsHere();
    if (waits) {
      const { HOLD_LIMIT_MS } = await import("../../src/renderer/src/app/stage/CardLayer");
      await new Promise((over) => setTimeout(over, HOLD_LIMIT_MS + 500));
    }
    await settled();
    expect(words("unread")).toBe("This record could not be read.");

    await drawBody(240);
    await expect.poll(() => words("unread")).toBeUndefined();
    await settled();
    expect(pastEdge()).toBeLessThanOrEqual(1);
    expect(seen()).toEqual({
      heights: [expect.any(Number), expect.any(Number)],
      shows: ["could not be read", "its details"],
    });
  },
);

// The same intent, for details already in sight: a record that came back on Info and is turned to Cards
// before its page draws neither says again that it could not be read nor goes back to its skeleton.
test("a record that came back keeps its details in sight when it is turned to Cards before its body draws", async () => {
  await emptyStage();
  await openRefused("caulk-seams");
  carries = true;
  brought = Promise.resolve();
  bridge.push("inf:devices:this-mac", controlling("in-reach", 5));
  await expect.poll(() => words("unread")).toBeUndefined();
  const seen = watchCard();
  await openAnew("cards");
  await expect.poll(() => words("goal")).toBeUndefined();
  await settled();
  await putBodyRow();
  expect(await tabReachesBody(), "no row takes the keyboard while none is in sight").toBe(false);
  await drawBody(240);
  await expect.poll(() => inRecord("body")?.offsetHeight).toBe(240);
  expect(await tabReachesBody()).toBe(true);
  expect(seen().shows).toEqual(["its details"]);
});

// Intent: #3286's review, "let the record change its size once, not twice". A task's use and its runs are a
// reading of their own, asked for at the press so that the record first draws with them.
test("a running task's use and run are in its record as its details show", async () => {
  await emptyStage();
  carries = true;
  const bring = holdDetails();
  opened = "drive-piles";
  bridge.answer("inf:computers:resources", running(opened));
  await openAnew();
  await expect.poll(drawn).toBe("a skeleton");
  await settled();
  const seen = watchCard();
  // Only what was asked before the details is answered, so nothing later can have brought the words.
  bridge.answer("inf:computers:resources", () => new Promise(() => {}));
  bring();
  await expect.poll(drawn).toBe("its details");
  expect(cell("resource-use")?.textContent).toMatch(USE_FACTS);
  expect(cell("load")?.textContent).toMatch(RUN_FACTS);
  await drawBody(28);
  await expect.poll(() => inRecord("body")?.offsetHeight).toBe(28);
  await settled();
  expect(pastEdge()).toBeLessThanOrEqual(1);
  expect(seen().heights).toHaveLength(2);
});

// The same intent, where the first mate had yet to read the computer: a first reading comes after the details.
test("a use and a run read after the record shows are there to scroll to, and leave the card's height alone", async () => {
  await emptyStage();
  carries = true;
  brought = Promise.resolve();
  bridge.answer("inf:computers:resources", UNREAD);
  opened = "coil-ropes";
  await openAnew();
  await expect.poll(() => cell("resource-use")?.textContent).toBe("Use unavailable");
  await drawBody(28);
  await settled();
  const room = cell("resource-use")?.getBoundingClientRect().width;
  const seen = watchCard();

  bridge.answer("inf:computers:resources", NOTHING_RUNS);
  bridge.push("inf:computers:resources", NOTHING_RUNS);
  await expect
    .poll(() => cell("resource-use")?.textContent)
    .toBe("No processes running for this task");
  expect(cell("resource-use")?.getBoundingClientRect().width).toBe(room);
  expect(pastEdge()).toBeLessThanOrEqual(1);

  bridge.answer("inf:computers:resources", running(opened));
  bridge.push("inf:computers:resources", running(opened));
  await expect.poll(() => cell("resource-use")?.textContent).toMatch(USE_FACTS);
  expect(cell("load")?.textContent).toMatch(RUN_FACTS);
  await settled();
  expect(seen().heights).toHaveLength(1);
  expect(pastEdge()).toBeGreaterThan(1);
  cell("load")?.scrollIntoView({ block: "nearest" });
  const card = cardBody()?.getBoundingClientRect();
  const run = cell("load")?.getBoundingClientRect();
  expect(run?.top).toBeGreaterThanOrEqual(card?.top ?? Number.NaN);
  expect(run?.bottom).toBeLessThanOrEqual(card?.bottom ?? Number.NaN);

  const before = shell()?.offsetHeight ?? 0;
  const title = inRecord("title");
  for (const type of ["pointerdown", "pointerup"])
    title?.dispatchEvent(new PointerEvent(type, { bubbles: true }));
  await pressBodyRow(["details"], 120);
  await expect
    .poll(() => shell()?.offsetHeight, { message: "the card follows a row pressed in it" })
    .toBeGreaterThan(before);
});

// Intent: docs/helper/readings-rest-unseen.md, "a Use cell opened there asks when the window is first seen":
// what a hidden window asks keeps the computers sampled for nobody.
test("a record opened while its window is hidden asks for no use until the window is seen", async () => {
  await emptyStage();
  carries = true;
  brought = Promise.resolve();
  opened = "drive-piles";
  bridge.answer("inf:computers:resources", running(opened));
  const { usePresence } = await import("../../src/renderer/src/ambient/presence");
  usePresence.setState({ away: true });
  onTestFinished(() => usePresence.setState({ away: false }));
  const before = bridge.requests("inf:computers:resources").length;
  const askedSince = () => bridge.requests("inf:computers:resources").length - before;
  await openAnew();
  await expect.poll(() => cell("resource-use")).not.toBeNull();
  expect(askedSince()).toBe(0);

  usePresence.setState({ away: false });
  await expect.poll(() => cell("resource-use")?.textContent).toMatch(USE_FACTS);
  expect(askedSince()).toBe(1);
});

// Intent: docs/keyboard.md, every feature works from the keyboard. Chromium draws no page that lies below
// the card's edge, so its row takes the keyboard undrawn, and focus is what brings it into sight.
test("a body below the card's edge takes the keyboard before it has drawn", async () => {
  await emptyStage();
  await page.viewport(APP_WINDOW.width, 420);
  carries = true;
  const bring = holdDetails();
  opened = "coil-ropes";
  await openAnew();
  await expect.poll(drawn).toBe("a skeleton");
  bring();
  await expect.poll(drawn).toBe("its details");
  await settled();
  const top = () => (inRecord("body")?.getBoundingClientRect().top ?? 0) + 1;
  const edge = cardBody()?.getBoundingClientRect().bottom ?? Number.NaN;
  expect(top(), "the body lies past the card's edge").toBeGreaterThan(edge);
  await putBodyRow();
  expect(await tabReachesBody()).toBe(true);
  expect(top()).toBeLessThan(edge);
  await openSize();
});

// Intent: INF-510, a record appears once, at the height it keeps. Its body's frame never draws
// under this bridge, so a record that waits for it is shown undrawn as the stage's hold ends.
test("a record whose details the window already holds waits for its body, unseen", async () => {
  carries = true;
  brought = Promise.resolve();
  opened = "chart-harbour";
  // A pointer resting on the task's row reads its record this way.
  await detailsHere();
  const { HOLD_LIMIT_MS } = await import("../../src/renderer/src/app/stage/CardLayer");
  await openAnew();
  await expect.poll(drawn, { timeout: HOLD_LIMIT_MS * 2 }).toBe("its details");
  expect(cameFirst()).toBe("stage:visible");
});
