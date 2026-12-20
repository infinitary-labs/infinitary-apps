import { expect, test } from "vitest";
import { type GlanceView, glancePage, readSignal } from "../../src/main/notch/page";
import { placeGlance } from "../../src/main/notch/placement";

// docs/glance.md: the page the glance draws. Intent: INF plan points 3-6 and 10 - two counts at
// rest, the list on a 0.3 s pointer rest, the pop's one line with its countdown, counts swapped
// right to left - from the captain's ask to build the plan exactly.
const display = {
  id: 1,
  internal: true,
  bounds: { x: 0, y: 0, width: 1728, height: 1117 },
  workArea: { x: 0, y: 38, width: 1728, height: 1079 },
};
const view: GlanceView = {
  working: "3",
  waiting: "2",
  workingLabel: "Crew working",
  waitingLabel: "Cards waiting on you",
  waitingHeading: "Waiting on you",
  workingHeading: "Working now",
  rtl: false,
  cards: [
    { id: "card-1", title: "Merge the sync fix", ask: "Ready to merge", project: "Infinitary" },
    { id: "card-2", title: "Pick a name", ask: "Decision", project: "Website" },
  ],
  tasks: [{ id: "task-1", key: "INF-12", title: "Fix the sync" }],
  pop: null,
  held: false,
};

async function open(placementKind: "notch" | "win32") {
  const placement =
    placementKind === "notch"
      ? placeGlance([display], "darwin", { left: 764, right: 764, top: 38 }).get(1)
      : placeGlance([display], "win32").get(1);
  if (!placement) throw new Error("no placement");
  const frame = document.createElement("iframe");
  frame.width = String(placement.window.width);
  frame.height = String(placement.window.height);
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.srcdoc = glancePage(placement, placementKind === "notch" ? "darwin" : "win32");
  document.body.replaceChildren(frame);
  await loaded;
  const win = frame.contentWindow as Window & {
    glance(next: GlanceView): void;
    console: { info(line: string): void };
  };
  const doc = win.document;
  // The page tells the main process with one console line each; this stands in for it.
  const lines: string[] = [];
  win.console.info = (line) => lines.push(line);
  const last = () => readSignal(lines.at(-1) ?? "");
  const byId = (id: string) => doc.getElementById(id) as HTMLElement;
  return { frame, win, doc, byId, lines, last };
}

for (const kind of ["notch", "win32"] as const) {
  test(`the ${kind} glance shows crew working and cards waiting, and drops the list after a 0.3 s rest`, async () => {
    const { frame, win, doc, byId, lines, last } = await open(kind);
    try {
      win.glance(view);
      expect(byId("left").textContent).toBe("3");
      expect(byId("right").textContent).toBe("2");
      expect(byId("left").getAttribute("aria-label")).toBe("Crew working: 3");
      expect(byId("right").getAttribute("aria-label")).toBe("Cards waiting on you: 2");
      expect(byId("list").checkVisibility()).toBe(false);

      byId("shape").dispatchEvent(new MouseEvent("mouseenter"));
      expect(lines.map(readSignal)).toContainEqual({ kind: "enter" });
      expect(byId("list").checkVisibility()).toBe(false);
      await expect.poll(() => byId("list").checkVisibility()).toBe(true);
      const rows = [...doc.querySelectorAll("#list .row")].map((row) => row.textContent);
      expect(rows).toEqual([
        "Ready to merge" + "Merge the sync fix" + "Infinitary",
        "Decision" + "Pick a name" + "Website",
        "INF-12" + "Fix the sync",
      ]);

      (doc.querySelectorAll("#list .row")[0] as HTMLElement).click();
      expect(last()).toEqual({ kind: "card", id: "card-1" });
      (doc.querySelectorAll("#list .row")[2] as HTMLElement).click();
      expect(last()).toEqual({ kind: "task", id: "task-1" });

      byId("shape").dispatchEvent(new MouseEvent("mouseleave"));
      expect(lines.map(readSignal)).toContainEqual({ kind: "leave" });
      await expect.poll(() => byId("list").checkVisibility()).toBe(false);
    } finally {
      frame.remove();
    }
  });
}

test("a pop shows one line with its countdown, and a click on it names the pop, not a row of the card", async () => {
  const { frame, win, doc, byId, lines, last } = await open("notch");
  try {
    win.glance({
      ...view,
      pop: {
        n: "7",
        id: "card-9",
        title: "Decision · Infinitary",
        body: "Pick a name",
        more: "More waiting: 2",
      },
    });
    expect(byId("pop").checkVisibility()).toBe(true);
    expect(byId("pop").textContent).toBe("Decision · InfinitaryPick a nameMore waiting: 2");
    expect(byId("line").checkVisibility()).toBe(true);
    expect(byId("list").checkVisibility()).toBe(false);
    byId("pop").click();
    expect(last()).toEqual({ kind: "pop", id: "7" });
    win.glance({ ...view, pop: null });
    expect(byId("pop").checkVisibility()).toBe(false);
  } finally {
    frame.remove();
  }
});

test("a right-to-left language swaps the two counts and the words follow", async () => {
  const { frame, win, doc, byId, lines, last } = await open("notch");
  try {
    win.glance({ ...view, rtl: true });
    expect(doc.documentElement.dir).toBe("rtl");
    expect(byId("left").textContent).toBe("2");
    expect(byId("right").textContent).toBe("3");
    expect(byId("left").getAttribute("aria-label")).toBe("Cards waiting on you: 2");
  } finally {
    frame.remove();
  }
});

test("the page's title signals are read whole and unknown titles are left alone", () => {
  expect(readSignal('glance:shape:[{"x":0,"y":0,"width":288,"height":70}]')).toEqual({
    kind: "shape",
    rects: [{ x: 0, y: 0, width: 288, height: 70 }],
  });
  expect(readSignal("glance:pop-done")).toEqual({ kind: "pop-done" });
  expect(readSignal("Infinitary")).toBeUndefined();
  expect(readSignal("glance:card")).toBeUndefined();
});

// The Windows window takes clicks only inside the shape the page last reported
// (`setShape`), so the report must be the shape asked for, never one measured mid-move.
for (const kind of ["notch", "win32"] as const) {
  test(`the ${kind} page reports the resting bar the moment the list closes, and the open shape while it is out`, async () => {
    const { frame, win, byId, lines } = await open(kind);
    try {
      const shapes = () =>
        lines
          .map(readSignal)
          .flatMap((signal) => (signal?.kind === "shape" ? [signal.rects[0]] : []));
      win.glance(view);
      const rest = shapes().at(-1);
      expect(rest?.height).toBeGreaterThan(0);
      expect(rest?.width).toBeLessThanOrEqual(frame.clientWidth);
      byId("shape").dispatchEvent(new MouseEvent("mouseenter"));
      await expect.poll(() => byId("list").checkVisibility()).toBe(true);
      const opened = shapes().at(-1);
      expect(opened?.width).toBe(frame.clientWidth);
      expect(opened?.height).toBeGreaterThan(rest?.height ?? 0);
      byId("shape").dispatchEvent(new MouseEvent("mouseleave"));
      // Straight after the close, with the drawing still shrinking.
      expect(shapes().at(-1)).toEqual(rest);
    } finally {
      frame.remove();
    }
  });
}

// A pop the open list covers has not been drawn: the page tells the glance it drew one
// only when its words are on screen, so the notification it replaced is not given up for it.
test("the page says it drew a pop only once the pop is on screen, not while the list covers it", async () => {
  const { frame, win, byId, lines } = await open("win32");
  try {
    const told = () =>
      lines.map(readSignal).flatMap((signal) => (signal?.kind === "pop-shown" ? [signal.id] : []));
    const pop = { n: "7", id: "card-9", title: "Pick a name", body: "Decision", more: "" };
    win.glance(view);
    byId("shape").dispatchEvent(new MouseEvent("mouseenter"));
    await expect.poll(() => byId("list").checkVisibility()).toBe(true);
    win.glance({ ...view, pop });
    expect(byId("pop").checkVisibility()).toBe(false);
    expect(told()).toEqual([]);
    byId("shape").dispatchEvent(new MouseEvent("mouseleave"));
    expect(byId("pop").checkVisibility()).toBe(true);
    expect(told()).toEqual(["7"]);
    // The same pop is not announced again by a redraw of the same view.
    win.glance({ ...view, pop });
    expect(told()).toEqual(["7"]);
    // A held pop (the overlay is up) is covered too, and drawn when it comes down.
    win.glance({ ...view, pop: { ...pop, n: "8" }, held: true });
    expect(told()).toEqual(["7"]);
    win.glance({ ...view, pop: { ...pop, n: "8" } });
    expect(told()).toEqual(["7", "8"]);
  } finally {
    frame.remove();
  }
});
