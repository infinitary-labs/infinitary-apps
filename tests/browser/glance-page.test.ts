import { expect, test } from "vitest";
import { type GlanceView, glancePage, readSignal } from "../../src/main/notch/page";
import { placeGlance, RIGHT_WING_WIDTH } from "../../src/main/notch/placement";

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

async function open(placementKind: "notch" | "win32", popMs?: number) {
  const placement =
    placementKind === "notch"
      ? placeGlance([display], "darwin", { left: 764, right: 764, top: 38 }).get(1)
      : placeGlance([display], "win32").get(1);
  if (!placement) throw new Error("no placement");
  const frame = document.createElement("iframe");
  frame.width = String(placement.window.width);
  frame.height = String(placement.window.height);
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.srcdoc = glancePage(placement, placementKind === "notch" ? "darwin" : "win32", popMs);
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
  const { frame, win, byId, last } = await open("notch");
  try {
    win.glance({
      ...view,
      pop: {
        n: "7",
        id: "card-9",
        from: "",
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
  const { frame, win, doc, byId } = await open("notch");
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
  expect(readSignal("glance:pop-done:7")).toEqual({ kind: "pop-done", id: "7" });
  expect(readSignal("glance:pop-done")).toBeUndefined();
  expect(readSignal("Infinitary")).toBeUndefined();
  expect(readSignal("glance:card")).toBeUndefined();
});

// The Windows window takes clicks only inside the shape the page last reported
// (`setShape`), so the report must be the shape asked for, never one measured mid-move.
for (const kind of ["notch", "win32"] as const) {
  test(`the ${kind} page takes clicks only where it is drawn: nothing of the open room before it grows, and the room is let go at once as it closes`, async () => {
    const { frame, win, byId, lines } = await open(kind);
    try {
      /** The box around the rows of the last reported shape. */
      const box = () => {
        const rects = lines
          .map(readSignal)
          .flatMap((signal) => (signal?.kind === "shape" ? [signal.rects] : []))
          .at(-1);
        const left = Math.min(...(rects ?? []).map((rect) => rect.x));
        const right = Math.max(...(rects ?? []).map((rect) => rect.x + rect.width));
        const bottom = Math.max(...(rects ?? []).map((rect) => rect.y + rect.height));
        return { width: right - left, height: bottom };
      };
      win.glance(view);
      const rest = box();
      expect(rest.height).toBeGreaterThan(0);
      expect(rest.width).toBeLessThanOrEqual(frame.clientWidth);
      byId("shape").dispatchEvent(new MouseEvent("mouseenter"));
      // The list is asked for, not yet drawn: the room it will take is not a target for a click yet.
      expect(box()).toEqual(rest);
      await expect.poll(() => byId("list").checkVisibility()).toBe(true);
      // Once the shape has grown, the report is the whole open shape.
      await expect
        .poll(() => box(), { timeout: 3000 })
        .toEqual({
          width: frame.clientWidth,
          height: expect.toSatisfy((h: number) => h > rest.height),
        });
      byId("shape").dispatchEvent(new MouseEvent("mouseleave"));
      // Straight after the close, with the drawing still shrinking.
      expect(box()).toEqual(rest);
    } finally {
      frame.remove();
    }
  });

  test(`the ${kind} page's rounded bar leaves its corners out of the clickable shape`, async () => {
    const { frame, win, lines } = await open(kind);
    try {
      win.glance(view);
      const rects = lines
        .map(readSignal)
        .flatMap((signal) => (signal?.kind === "shape" ? [signal.rects] : []))
        .at(-1);
      // A rounded bottom has narrower rows than the middle of the bar.
      const widths = (rects ?? []).map((rect) => rect.width);
      expect(Math.min(...widths)).toBeLessThan(Math.max(...widths));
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
    const pop = {
      n: "7",
      id: "card-9",
      from: "",
      title: "Pick a name",
      body: "Decision",
      more: "",
    };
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Review of the Notch change, item 4: one line, the first mate's name first, the long name cut and the count kept.
test("a pop is one line: the first mate, the ask, the name cut to fit, and the count, clear of the countdown", async () => {
  const { frame, win, byId } = await open("notch");
  try {
    win.glance({
      ...view,
      pop: {
        n: "7",
        id: "card-9",
        from: "Harbour crew",
        title: "Decision",
        body: "Which of the three long harbour names should the lighthouse take first this spring",
        more: "More waiting: 2",
      },
    });
    // Past the shape's own growth.
    await sleep(400);
    const pop = byId("pop");
    const parts = [...pop.children].map((part) => part.getBoundingClientRect());
    expect(pop.textContent).toContain("Harbour crew");
    // One row: every part starts at the top of the first, and none wraps below it.
    for (const part of parts) expect(Math.abs(part.top - parts[0]!.top)).toBeLessThan(4);
    const name = byId("pop").querySelector(".b") as HTMLElement;
    expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
    // The card's name is cut first: the first mate and the ask stay whole.
    for (const kept of [".f", ".t"]) {
      const part = pop.querySelector(kept) as HTMLElement;
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth + 1);
    }
    const more = pop.querySelector(".m")?.getBoundingClientRect();
    const shape = byId("shape").getBoundingClientRect();
    expect(more?.right).toBeLessThanOrEqual(shape.right);
    // The countdown line sits below the words, never across them.
    const words = pop.getBoundingClientRect();
    expect(byId("line").getBoundingClientRect().top).toBeGreaterThanOrEqual(words.bottom - 1);
  } finally {
    frame.remove();
  }
});

// Review: Kun Chen asked for the card's name to be cut first. The title shrinks to nothing before the first mate or
// the ask shortens, and the waiting count never clips.
const LONG_TITLE =
  "Which of the three long harbour names should the lighthouse take first this spring ".repeat(3);
const LONG_MATE = "The Harbour Crew of the Northern Lighthouse";
const LONG_ASK = "Une décision attend votre réponse";
const COUNT = "More waiting: 12";
const cases = [
  { name: "a long first mate", from: LONG_MATE, ask: "Decision" },
  { name: "a long translated ask", from: "Harbour crew", ask: LONG_ASK },
  { name: "a long first mate and a long ask", from: LONG_MATE, ask: LONG_ASK },
];
for (const one of cases) {
  test(`with ${one.name} and a waiting count, the card name gives way first and the count stays whole`, async () => {
    const { frame, win, byId } = await open("notch");
    try {
      const pop = (body: string) => ({
        n: "7",
        id: "card-9",
        from: one.from,
        title: one.ask,
        body,
        more: COUNT,
      });
      const part = (name: string) => byId("pop").querySelector(name) as HTMLElement;
      win.glance({ ...view, pop: pop("") });
      await sleep(400);
      const natural = [".f", ".t", ".m"].map((name) => part(name).getBoundingClientRect().width);
      win.glance({ ...view, pop: pop(LONG_TITLE) });
      await sleep(400);
      // The name is cut, and every other part keeps its whole width, to the last fraction of a pixel.
      expect(part(".b").scrollWidth).toBeGreaterThan(part(".b").clientWidth);
      for (const [i, name] of [".f", ".t", ".m"].entries())
        expect(part(name).getBoundingClientRect().width).toBeGreaterThanOrEqual(
          (natural[i] ?? 0) - 0.01,
        );
      expect(part(".m").getBoundingClientRect().right).toBeLessThanOrEqual(
        byId("shape").getBoundingClientRect().right,
      );
    } finally {
      frame.remove();
    }
  });
}

test("when the first mate and the ask alone overflow, they shorten and the waiting count stays whole", async () => {
  const { frame, win, byId } = await open("notch");
  try {
    win.glance({
      ...view,
      pop: {
        n: "7",
        id: "card-9",
        from: LONG_MATE.repeat(3),
        title: LONG_ASK.repeat(3),
        body: LONG_TITLE,
        more: COUNT,
      },
    });
    await sleep(400);
    const more = byId("pop").querySelector(".m") as HTMLElement;
    expect(more.scrollWidth).toBeLessThanOrEqual(more.clientWidth);
    expect(more.getBoundingClientRect().right).toBeLessThanOrEqual(
      byId("shape").getBoundingClientRect().right,
    );
    const name = byId("pop").querySelector(".b") as HTMLElement;
    expect(name.clientWidth).toBe(0);
  } finally {
    frame.remove();
  }
});

const POP = { n: "7", id: "card-9", from: "", title: "Decision", body: "Pick a name", more: "" };

// Plan point 5: a pop stays six seconds; a pointer on it holds that time and the rest runs on leaving.
test("a pop under the pointer keeps its place, stays clickable, and resumes the time it had left", async () => {
  const { frame, win, byId, lines } = await open("notch", 2000);
  try {
    const done = () => lines.map(readSignal).filter((signal) => signal?.kind === "pop-done");
    win.glance({ ...view, pop: POP });
    await sleep(800);
    byId("shape").dispatchEvent(new MouseEvent("mouseenter"));
    // Past the list's rest time, the pointer's rest does not swap the pop for the list.
    await sleep(500);
    expect(byId("pop").checkVisibility()).toBe(true);
    expect(byId("list").checkVisibility()).toBe(false);
    byId("pop").click();
    expect(lines.map(readSignal)).toContainEqual({ kind: "pop", id: "7" });
    await sleep(900);
    expect(done()).toEqual([]);
    const left = Date.now();
    byId("shape").dispatchEvent(new MouseEvent("mouseleave"));
    await expect.poll(done, { timeout: 3000 }).toEqual([{ kind: "pop-done", id: "7" }]);
    // About 1.2 s of the 2 s were left: neither the whole time again nor a shorter stand-in.
    const waited = Date.now() - left;
    expect(waited).toBeGreaterThan(900);
    expect(waited).toBeLessThan(1800);
  } finally {
    frame.remove();
  }
});

// Plan point 6: a pop is shown six seconds in all; the list covering it for a while does not start them over.
test("a pop the list covers and then reveals goes on with the time it had left, not a fresh six seconds", async () => {
  const { frame, win, lines } = await open("notch", 2000);
  try {
    const done = () => lines.map(readSignal).filter((signal) => signal?.kind === "pop-done");
    win.glance({ ...view, pop: POP });
    await sleep(1200);
    win.glance({ ...view, pop: POP, held: true });
    await sleep(400);
    expect(done()).toEqual([]);
    const revealed = Date.now();
    win.glance({ ...view, pop: POP });
    // The line goes on too, from where the time left puts it, not from full.
    const running = win.document.querySelector("#line u")?.getAnimations()[0];
    // 1.2 s of the 2 s had passed, so the line is past its middle.
    const drawn = Number(running?.effect?.getComputedTiming().progress);
    expect(drawn).toBeGreaterThan(0.5);
    expect(drawn).toBeLessThan(0.75);
    await expect.poll(done, { timeout: 3000 }).toEqual([{ kind: "pop-done", id: "7" }]);
    // About 0.8 s of the 2 s were left.
    expect(Date.now() - revealed).toBeGreaterThan(500);
    expect(Date.now() - revealed).toBeLessThan(1500);
  } finally {
    frame.remove();
  }
});

test("the counts keep their own left to right order in a right to left language: one swap, one each side", async () => {
  const { frame, win, byId } = await open("notch");
  try {
    win.glance({ ...view, rtl: true });
    const left = byId("left").getBoundingClientRect();
    const right = byId("right").getBoundingClientRect();
    expect(left.left).toBeLessThan(right.left);
    // Working is 3 and waiting 2: working sits on the right.
    expect(byId("left").textContent).toBe("2");
    expect(byId("right").textContent).toBe("3");
    win.glance({ ...view, rtl: false });
    expect(byId("left").getBoundingClientRect().left).toBeLessThan(
      byId("right").getBoundingClientRect().left,
    );
    expect(byId("left").textContent).toBe("3");
  } finally {
    frame.remove();
  }
});

// Plan point 6, and every feature working from the keyboard: the rows are buttons a key presses.
test("a row takes the keyboard: Enter on a card and Space on a task activate it, and the arrows move between rows", async () => {
  const { frame, win, doc, byId, lines, last } = await open("notch");
  try {
    win.glance(view);
    byId("shape").dispatchEvent(new MouseEvent("mouseenter"));
    await expect.poll(() => byId("list").checkVisibility()).toBe(true);
    const rows = [...doc.querySelectorAll<HTMLElement>("#list .row")];
    expect(rows.map((row) => row.getAttribute("role"))).toEqual(["button", "button", "button"]);
    rows[0]?.focus();
    rows[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(doc.activeElement).toBe(rows[1]);
    rows[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(last()).toEqual({ kind: "card", id: "card-1" });
    rows[2]?.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(lines.map(readSignal)).toContainEqual({ kind: "task", id: "task-1" });
  } finally {
    frame.remove();
  }
});

test("the notch's right count sits in its own shorter wing, so the bar ends before the hidden-items arrow", async () => {
  const { frame, win, byId } = await open("notch");
  try {
    win.glance(view);
    expect(byId("right").getBoundingClientRect().width).toBe(RIGHT_WING_WIDTH);
    expect(byId("left").getBoundingClientRect().width).toBeGreaterThan(RIGHT_WING_WIDTH);
  } finally {
    frame.remove();
  }
});
