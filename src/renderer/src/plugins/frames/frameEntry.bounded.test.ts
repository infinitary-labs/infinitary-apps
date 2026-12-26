import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

/**
 * Which frame counts as holding focus in a paired browser, from the captain's
 * choice on the careful review (2026-12-26) to finish the guard that returns
 * their typing to the message box: a frame counts only when the captain
 * pressed in it, moved into it by Tab, or the window moved focus there; focus
 * a frame's own script took goes back to what had it; and a frame that took
 * it from the captain's typing, or from another frame, counts for nothing
 * until its next document.
 *
 * A bounded check: every order of the acts below, up to ORDER_LIMIT of them,
 * runs through the real `guardFrameEntry`, `framePress` and `frameFocus`. The
 * page is a stand-in that tells them what Chromium and WebKit tell a page, in
 * their order. The expected holder is worked out from the acts alone.
 */

const ORDER_LIMIT = 5;
/** Longer than any act takes to settle, and shorter than the 2 seconds that count as typing. */
const SETTLE_MS = 20;
const LATE_MS = 5;
const PAUSE_MS = 6_000;

type Heard = (event: { target?: unknown; key?: string }) => void;
class Listeners {
  private readonly heard = new Map<string, Set<Heard>>();
  addEventListener(type: string, listener: Heard) {
    this.heard.set(type, (this.heard.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: Heard) {
    this.heard.get(type)?.delete(listener);
  }
  tell(type: string, event: { target?: unknown; key?: string } = {}) {
    for (const listener of [...(this.heard.get(type) ?? [])]) listener(event);
  }
}

let page: Page;

class FakeElement {
  constructor(readonly typing: boolean) {}
  matches() {
    return this.typing;
  }
  focus() {
    page.move(this, "own");
  }
  blur() {
    page.move(null, "own");
  }
}
class FakeFrame extends FakeElement {
  constructor() {
    super(false);
  }
  readonly contentWindow = { focus: () => page.move(this, "inside") };
}

/** The page's side of a frame's channel, and what the frame's bridge says on it. */
class FakePort {
  onmessage: ((event: { data: string }) => void) | null = null;
  private late: string[] = [];
  say(word: string) {
    this.onmessage?.({ data: word });
  }
  /** A press the frame's process sends only after the page heard focus move, or once asked. */
  sayLate(word: string) {
    this.late.push(word);
    setTimeout(() => this.sayHeldBack(), LATE_MS);
  }
  private sayHeldBack() {
    for (const word of this.late.splice(0)) this.say(word);
  }
  postMessage() {
    queueMicrotask(() => {
      this.sayHeldBack();
      this.say("said");
    });
  }
  close() {}
}

class Page {
  readonly window = Object.assign(new Listeners(), {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  });
  readonly document = Object.assign(new Listeners(), {
    activeElement: null as FakeElement | null,
    documentElement: { hasAttribute: () => true },
  });
  /**
   * Moves focus as a browser does. `own` is the page's own `focus()` or
   * `blur()`, which alone names a frame in `focusin`; `inside` is a click, a
   * Tab or a script in the frame, which look the same to the page.
   */
  move(to: FakeElement | null, how: "own" | "inside") {
    const from = this.document.activeElement;
    if (from === to) return;
    const fromFrame = from instanceof FakeFrame;
    if (fromFrame && to instanceof FakeFrame) {
      this.document.activeElement = to;
      if (how === "own") this.document.tell("focusin", { target: to });
      this.window.tell("message");
      return;
    }
    if (fromFrame) {
      this.document.activeElement = null;
      this.window.tell("focus");
      this.document.tell("focusout", { target: from });
    } else if (from) this.document.tell("focusout", { target: from });
    this.document.activeElement = to;
    if (to instanceof FakeFrame) this.window.tell("blur");
    if (to && (how === "own" || !(to instanceof FakeFrame)))
      this.document.tell("focusin", { target: to });
  }
}

type World = { box: FakeElement; frames: [Seat, Seat] };
type Seat = { frame: FakeFrame; port: FakePort };
type Held = { by: FakeElement | null; takers: Set<FakeFrame>; typedAt: number };

type Act = {
  name: string;
  run: (world: World) => void;
  /** What the act alone makes of who holds focus. */
  means: (held: Held, world: World, now: number) => void;
};

const inFrame = (at: 0 | 1, name: string): Act[] => [
  {
    name: `press in ${name}`,
    run: ({ frames }) => {
      frames[at].port.say("press");
      page.move(frames[at].frame, "inside");
    },
    means: (held, { frames }) => {
      held.by = frames[at].frame;
    },
  },
  {
    name: `press in ${name}, said late`,
    run: ({ frames }) => {
      frames[at].port.sayLate("press");
      page.move(frames[at].frame, "inside");
      if (page.document.activeElement === frames[at].frame) page.window.tell("message");
    },
    means: (held, { frames }) => {
      held.by = frames[at].frame;
    },
  },
  {
    name: `${name}'s script takes focus`,
    run: ({ frames }) => {
      // It says it was pressed, on a channel of its own.
      const forged = new FakePort();
      press.hearPresses(as(frames[at].frame), forged as unknown as MessagePort);
      forged.say("press");
      page.move(frames[at].frame, "inside");
      page.window.tell("message");
    },
    means: (held, { frames }, now) => {
      const thief = frames[at].frame;
      if (held.by === thief) return;
      const typing = held.by?.typing === true && now - held.typedAt < 2_000;
      if (typing || held.by instanceof FakeFrame) held.takers.add(thief);
    },
  },
  {
    name: `the window moves focus into ${name}`,
    run: ({ frames }) => frames[at].frame.focus(),
    means: (held, { frames }) => {
      held.by = frames[at].frame;
    },
  },
];

const ACTS: Act[] = [
  {
    name: "press the message box",
    run: ({ box }) => {
      page.window.tell("pointerdown");
      page.move(box, "inside");
    },
    means: (held, { box }) => {
      held.by = box;
    },
  },
  {
    name: "type a key",
    run: () => {
      // The page hears no key while a frame holds focus.
      if (!(page.document.activeElement instanceof FakeFrame))
        page.window.tell("keydown", { key: "a" });
    },
    means: (held, _world, now) => {
      if (!(held.by instanceof FakeFrame)) held.typedAt = now;
    },
  },
  {
    name: "Tab",
    run: ({ frames: [first, second] }) => {
      const at = page.document.activeElement;
      if (at === first.frame) {
        first.port.say("tab");
        page.move(second.frame, "inside");
      } else if (at !== second.frame) {
        page.window.tell("keydown", { key: "Tab" });
        page.move(first.frame, "inside");
      }
    },
    means: (held, { frames: [first, second] }) => {
      if (held.by === first.frame) held.by = second.frame;
      else if (held.by !== second.frame) held.by = first.frame;
    },
  },
  { name: "wait 6 seconds", run: () => vi.advanceTimersByTime(PAUSE_MS), means: () => {} },
  ...inFrame(0, "the card"),
  ...inFrame(1, "the panel"),
];

let entry: typeof import("./frameEntry");
let press: typeof import("./framePress");
const as = (frame: FakeFrame) => frame as unknown as HTMLIFrameElement;

vi.mock("../../app/focusRecovery", () => ({ available: () => true }));

beforeAll(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLIFrameElement", FakeFrame);
  entry = await import("./frameEntry");
  press = await import("./framePress");
});
beforeEach(() => vi.setSystemTime(0));
afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function settle() {
  // The frame's answer crosses two microtasks each way.
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  vi.advanceTimersByTime(SETTLE_MS);
}

/** Plays the acts in a fresh window; what first differs from what they make of it, or null. */
async function play(acts: Act[]): Promise<string | null> {
  page = new Page();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  const world: World = {
    box: new FakeElement(true),
    frames: [
      { frame: new FakeFrame(), port: new FakePort() },
      { frame: new FakeFrame(), port: new FakePort() },
    ],
  };
  const stop = entry.guardFrameEntry();
  try {
    for (const { frame, port } of world.frames)
      press.hearPresses(as(frame), port as unknown as MessagePort);
    world.box.focus();
    await settle();
    const held: Held = { by: world.box, takers: new Set(), typedAt: Number.NEGATIVE_INFINITY };
    const done: string[] = [];
    for (const act of acts) {
      done.push(act.name);
      act.means(held, world, performance.now());
      act.run(world);
      await settle();
      const who = (each: FakeElement | null) =>
        each === world.box
          ? "message box"
          : each === world.frames[0].frame
            ? "card"
            : each === world.frames[1].frame
              ? "panel"
              : "nothing";
      const at = page.document.activeElement;
      if (at !== held.by) return `${done.join(" > ")}: ${who(at)} has focus, not ${who(held.by)}`;
      for (const { frame } of world.frames) {
        const counts = held.by === frame && !held.takers.has(frame);
        if (press.holdsAdmittedFocus(as(frame)) !== counts)
          return `${done.join(" > ")}: the ${who(frame)} ${counts ? "does not count" : "counts"}`;
      }
    }
    return null;
  } finally {
    stop();
  }
}

it(`lets a frame hold focus only by the captain's or the window's act, in every order of up to ${ORDER_LIMIT}`, async () => {
  const wrong: string[] = [];
  let orders = 0;
  // Every shorter order is the start of one of these, and each act is checked as it lands.
  const each = async (acts: Act[]): Promise<void> => {
    if (acts.length === ORDER_LIMIT) {
      orders += 1;
      const fault = await play(acts);
      if (fault && wrong.length < 5) wrong.push(fault);
      return;
    }
    for (const act of ACTS) await each([...acts, act]);
  };
  await each([]);
  expect(wrong).toEqual([]);
  expect(orders).toBe(ACTS.length ** ORDER_LIMIT);
}, 60_000);
