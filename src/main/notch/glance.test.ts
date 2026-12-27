import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The release review's three blockers on the glance (docs/glance.md): a notification
// the glance took but never drew must post after all, a click on a pop must name that
// it is about this computer's own first mate, and a glance on Windows must neither stay
// over a program that takes the whole screen nor leave its window catching clicks.
const h = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;
  const state = {
    windows: [] as unknown[],
    loads: "ok" as "ok" | "fail",
    draws: "ok" as "ok" | "fail",
    program: null as { left: number; top: number; right: number; bottom: number } | null,
    /** The camera guides AppKit gives the built-in display, when it has a housing. */
    camera: undefined as { left: number; right: number; top: number } | undefined,
    cursor: { x: 100, y: 100 },
    /** How many times the front window was read natively. */
    reads: 0,
    screenHandlers: new Map<string, Handler>(),
    appHandlers: new Map<string, Handler>(),
    powerHandlers: new Map<string, Handler>(),
  };
  const display = {
    id: 1,
    internal: false,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 24, width: 1920, height: 1056 },
  };
  const second = {
    id: 2,
    internal: false,
    bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
    workArea: { x: 1920, y: 24, width: 1920, height: 1056 },
  };
  class FakeWindow {
    destroyed = false;
    visible = false;
    ignoring: boolean | undefined;
    shape: unknown;
    bounds: { x: number; y: number; width: number; height: number }[] = [];
    console: Handler | undefined;
    calls: string[] = [];
    webContents = {
      on: (_name: string, handler: Handler) => {
        this.console = handler;
      },
      executeJavaScript: vi.fn(() =>
        state.draws === "ok" ? Promise.resolve() : Promise.reject(new Error("no page")),
      ),
    };
    constructor() {
      state.windows.push(this);
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setHiddenInMissionControl() {}
    setBounds(rect: { x: number; y: number; width: number; height: number }) {
      this.bounds.push(rect);
    }
    setShape(rects: unknown) {
      this.shape = rects;
    }
    setIgnoreMouseEvents(on: boolean) {
      this.ignoring = on;
    }
    once() {}
    loadURL() {
      return state.loads === "ok" ? Promise.resolve() : Promise.reject(new Error("no load"));
    }
    showInactive() {
      this.visible = true;
      this.calls.push("show");
    }
    hide() {
      this.visible = false;
      this.calls.push("hide");
    }
    destroy() {
      this.destroyed = true;
    }
    isDestroyed() {
      return this.destroyed;
    }
    isFocused() {
      return false;
    }
  }
  return { state, display, second, FakeWindow };
});

vi.mock("electron", () => ({
  app: { on: (name: string, handler: () => void) => h.state.appHandlers.set(name, handler) },
  BrowserWindow: h.FakeWindow,
  powerMonitor: {
    on: (name: string, handler: () => void) => h.state.powerHandlers.set(name, handler),
  },
  screen: {
    on: (name: string, handler: () => void) => h.state.screenHandlers.set(name, handler),
    getAllDisplays: () => [h.display, h.second],
    dipToScreenRect: (_window: unknown, rect: unknown) => rect,
    getCursorScreenPoint: () => h.state.cursor,
    getDisplayNearestPoint: () => (h.state.cursor.x < 1920 ? h.display : h.second),
  },
}));
vi.mock("../windows", () => ({
  appWindows: () => [],
  personWindows: () => [],
  markNotchWindow: () => {},
}));
vi.mock("../windowsFront", () => ({
  fullScreenWindow: () => {
    h.state.reads += 1;
    return h.state.program;
  },
}));
vi.mock("./guides", () => ({ cameraOn: async () => h.state.camera }));
vi.mock("@shared/i18n/current", () => ({ onLanguageChange: () => () => {} }));

import { type GlanceEnv, NotchGlance } from "./glance";

const FILLS_FIRST = { left: 0, top: 0, right: 1920, bottom: 1080 };
const WORKING = { at: 1, waiting: 0, working: 2, open: 1, cards: [], tasks: [] };
const NOTICE = { title: "Decision", body: "Pick a harbour\nmore", cardId: "card-1" };

/** The Windows watch's listeners, run by hand: who listens, and each event. */
const clock = { runs: [] as (() => void)[] };

const noticed: string[] = [];

function make(platform: "darwin" | "win32", more: Partial<GlanceEnv> = {}) {
  const openCard = vi.fn();
  const glance = new NotchGlance({
    ...more,
    platform,
    rightToLeft: () => false,
    overlayUp: () => false,
    onOverlay: () => {},
    noticed: (cardId) => noticed.push(cardId),
    openCard,
    watchFront: (run) => {
      clock.runs.push(run);
      return () => {
        clock.runs = clock.runs.filter((each) => each !== run);
      };
    },
    openTask: () => {},
  });
  return { glance, openCard };
}

type Fake = InstanceType<typeof h.FakeWindow>;
/** The first display's window and the second's, in the order they were made. */
const first = () => h.state.windows[0] as Fake;
const secondWindow = () => h.state.windows[1] as Fake;
/** The number of the pop the page was last told to draw, as the page names it back. */
function popNumber(win: Fake): string {
  const calls = win.webContents.executeJavaScript.mock.calls as unknown as [string][];
  const script = [...calls].reverse().find(([text]) => text.includes('"pop":{'))?.[0] ?? "";
  return /"n":"(\d+)"/.exec(script)?.[1] ?? "";
}
/** The page tells the glance it drew the pop that is on show. */
function drawn(win: Fake): void {
  win.console?.({ message: `glance:pop-shown:${popNumber(win)}` });
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

async function shown(platform: "darwin" | "win32") {
  const made = make(platform);
  made.glance.setOn(true);
  await flush();
  made.glance.update(WORKING);
  await flush();
  await flush();
  return made;
}

beforeEach(() => {
  h.state.windows = [];
  h.state.loads = "ok";
  h.state.draws = "ok";
  h.state.program = null;
  h.state.camera = undefined;
  h.display.internal = false;
  h.state.appHandlers.clear();
  h.state.powerHandlers.clear();
  clock.runs = [];
  noticed.length = 0;
});

describe("a notification the glance took but never drew posts after all", () => {
  it("posts when the page cannot be loaded", async () => {
    h.state.loads = "fail";
    const { glance } = make("win32");
    glance.setOn(true);
    await flush();
    const lost = vi.fn();
    expect(glance.pop(NOTICE, lost)).toBe(true);
    await flush();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("posts when the page refuses its first drawing", async () => {
    h.state.draws = "fail";
    const { glance } = make("win32");
    glance.setOn(true);
    await flush();
    const lost = vi.fn();
    glance.pop(NOTICE, lost);
    await flush();
    await flush();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("posts when the screen locks before the page said it drew the pop, and not after", async () => {
    const { glance } = await shown("win32");
    const seen = vi.fn();
    glance.pop(NOTICE, seen);
    await flush();
    drawn(first());
    h.state.powerHandlers.get("lock-screen")?.();
    // The page drew it, so its words were seen and nothing posts for them.
    expect(seen).not.toHaveBeenCalled();

    h.state.powerHandlers.get("unlock-screen")?.();
    await flush();
    const unseen = vi.fn();
    glance.pop({ ...NOTICE, cardId: "card-2" }, unseen);
    await flush();
    // The page was handed the pop but never said it drew it, as when the open list covers it.
    h.state.powerHandlers.get("lock-screen")?.();
    expect(unseen).toHaveBeenCalledTimes(1);
  });

  it("posts when the pop's time runs out before the page ever drew it", async () => {
    const { glance } = await shown("win32");
    const lost = vi.fn();
    glance.pop(NOTICE, lost);
    await flush();
    first().console?.({ message: `glance:pop-done:${popNumber(first())}` });
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("lets a repeated pop-done for a pop that already went leave its successor on show", async () => {
    const { glance } = await shown("win32");
    const lost = vi.fn();
    glance.pop(NOTICE, vi.fn());
    glance.pop({ ...NOTICE, cardId: "card-9" }, lost);
    await flush();
    const old = popNumber(first());
    drawn(first());
    first().console?.({ message: `glance:pop-done:${old}` });
    await flush();
    // The successor is on show now and still owed; the word for the old one again retires nothing.
    first().console?.({ message: `glance:pop-done:${old}` });
    expect(lost).not.toHaveBeenCalled();
    glance.dispose();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("posts what it still owes when the app quits", async () => {
    const { glance } = await shown("win32");
    const lost = vi.fn();
    glance.pop(NOTICE, lost);
    await flush();
    glance.dispose();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("posts nothing for a pop the page drew and the person let run out", async () => {
    const { glance } = await shown("win32");
    const lost = vi.fn();
    glance.pop(NOTICE, lost);
    await flush();
    drawn(first());
    first().console?.({ message: `glance:pop-done:${popNumber(first())}` });
    glance.dispose();
    expect(lost).not.toHaveBeenCalled();
  });

  it("keeps a pending notice when a click lands on an unrelated row", async () => {
    const { glance } = await shown("win32");
    const lost = vi.fn();
    glance.pop(NOTICE, lost);
    await flush();
    first().console?.({ message: "glance:card:card-7" });
    expect(lost).not.toHaveBeenCalled();
    // Still the pop on show, still owed: hiding it now posts the notification.
    h.state.powerHandlers.get("lock-screen")?.();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("does not take the notice at all while it would not show", async () => {
    const { glance } = await shown("win32");
    h.state.program = FILLS_FIRST;
    expect(glance.pop(NOTICE, vi.fn())).toBe(false);
  });
});

describe("a click on a pop does what its notification's click does first", () => {
  it("hands the pop's own opener to the app, and none for a row", async () => {
    const { glance, openCard } = await shown("darwin");
    const opening = vi.fn(async () => true);
    glance.pop({ ...NOTICE, opening }, vi.fn());
    await flush();
    first().console?.({ message: `glance:pop:${popNumber(first())}` });
    first().console?.({ message: "glance:card:card-7" });
    expect(openCard.mock.calls).toEqual([
      ["card-1", opening, true],
      ["card-7", undefined, false],
    ]);
  });

  it("treats a row of the pop's own card as a row: no opener, and the pop stays owed", async () => {
    const { glance, openCard } = await shown("darwin");
    const opening = vi.fn(async () => true);
    const lost = vi.fn();
    glance.pop({ ...NOTICE, opening }, lost);
    await flush();
    first().console?.({ message: "glance:card:card-1" });
    expect(openCard.mock.calls).toEqual([["card-1", undefined, false]]);
    h.state.powerHandlers.get("lock-screen")?.();
    expect(lost).toHaveBeenCalledTimes(1);
  });
});

describe("on Windows the glance leaves only the display a program fills, at once, and comes back when it ends", () => {
  it("hides the first display alone while a program fills it", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    expect(first().visible).toBe(true);
    expect(secondWindow().visible).toBe(true);
    h.state.program = FILLS_FIRST;
    for (const run of clock.runs) run();
    expect(first().visible).toBe(false);
    expect(secondWindow().visible).toBe(true);
    made.glance.dispose();
  });

  it("does not hide for a program that fills only part of a display", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    h.state.program = { left: 0, top: 0, right: 1920, bottom: 1040 };
    for (const run of clock.runs) run();
    expect(first().visible).toBe(true);
    made.glance.dispose();
  });

  it("comes back by itself when the program ends, with no event of the app's to hear", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    // A window spanning both displays hides both: nothing is on screen, yet the watch must go on.
    h.state.program = { left: 0, top: 0, right: 3840, bottom: 1080 };
    for (const run of clock.runs) run();
    expect(first().visible).toBe(false);
    expect(secondWindow().visible).toBe(false);
    // Hidden, the watch is still running: the glance has something to say.
    expect(clock.runs).toHaveLength(1);
    h.state.program = null;
    for (const run of clock.runs) run();
    await flush();
    expect(first().visible).toBe(true);
    made.glance.dispose();
  });

  it("redraws nothing on an event that finds every display as it was", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    const drawsBefore = [first(), secondWindow()].map(
      (win) => win.webContents.executeJavaScript.mock.calls.length,
    );
    for (let tick = 0; tick < 3; tick++) for (const run of clock.runs) run();
    await flush();
    expect(
      [first(), secondWindow()].map((win) => win.webContents.executeJavaScript.mock.calls.length),
    ).toEqual(drawsBefore);
    made.glance.dispose();
  });

  it("on a tick that finds one display changed, redraws that one only", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    h.state.program = FILLS_FIRST;
    for (const run of clock.runs) run();
    await flush();
    const drawsOfSecond = secondWindow().webContents.executeJavaScript.mock.calls.length;
    const drawsOfFirst = first().webContents.executeJavaScript.mock.calls.length;
    h.state.program = null;
    for (const run of clock.runs) run();
    await flush();
    expect(first().webContents.executeJavaScript.mock.calls.length).toBe(drawsOfFirst + 1);
    expect(secondWindow().webContents.executeJavaScript.mock.calls.length).toBe(drawsOfSecond);
    made.glance.dispose();
  });

  it("reads the front window once for a tick, however many displays there are", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    h.state.reads = 0;
    for (const run of clock.runs) run();
    expect(h.state.reads).toBe(1);
    made.glance.dispose();
  });

  it("reads no window at all while the screen is locked", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    h.state.powerHandlers.get("lock-screen")?.();
    h.state.reads = 0;
    for (const run of clock.runs) run();
    expect(h.state.reads).toBe(0);
    made.glance.dispose();
  });

  it("listens to nothing while there is nothing to say", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update({ ...WORKING, working: 0, open: 0 });
    await flush();
    expect(clock.runs).toHaveLength(0);
  });

  it("passes the page's reported shape to the window and no more", async () => {
    const { glance } = await shown("win32");
    first().console?.({
      message: `glance:shape:${JSON.stringify([{ x: 84, y: 0, width: 120, height: 28 }])}`,
    });
    expect(first().shape).toEqual([{ x: 84, y: 0, width: 120, height: 28 }]);
    glance.dispose();
  });

  it("on a Mac, a hidden window goes back to passing clicks through even if the pointer was on it", async () => {
    const { glance } = await shown("darwin");
    first().console?.({ message: "glance:enter" });
    expect(first().ignoring).toBe(false);
    h.state.powerHandlers.get("lock-screen")?.();
    expect(first().ignoring).toBe(true);
    expect(first().visible).toBe(false);
    glance.dispose();
  });
});

describe("a display that changes size keeps the window and the bar drawn in it together", () => {
  it("tells the loaded page the new window and bar when the size changes under the same layout", async () => {
    const { glance } = await shown("win32");
    const calls = () =>
      (first().webContents.executeJavaScript.mock.calls as unknown as [string][])
        .map(([text]) => text)
        .filter((text) => text.startsWith("window.place("));
    const before = calls().length;
    h.display.bounds = { ...h.display.bounds, width: 2560 };
    h.state.screenHandlers.get("display-metrics-changed")?.();
    await flush();
    const told = calls();
    expect(told.length).toBe(before + 1);
    const geometry = JSON.parse(told[told.length - 1]?.slice("window.place(".length, -1) ?? "{}");
    const moved = first().bounds[first().bounds.length - 1];
    expect(geometry.window).toBe(moved?.width);
    expect(geometry.window).toBeGreaterThan(0);
    glance.dispose();
    h.display.bounds = { ...h.display.bounds, width: 1920 };
  });

  it("tells the page the new bar when only the camera housing changes and the layout stays a notch", async () => {
    h.display.internal = true;
    h.display.workArea.y = 24;
    h.state.camera = { left: 870, right: 870, top: 38 };
    const { glance } = await shown("darwin");
    const placed = () =>
      (first().webContents.executeJavaScript.mock.calls as unknown as [string][])
        .map(([text]) => text)
        .filter((text) => text.startsWith("window.place("))
        .map((text) => JSON.parse(text.slice("window.place(".length, -1)));
    const before = placed().length;
    // The display keeps its size and its layout; its housing is 20 points narrower than it was (180 points before).
    h.state.camera = { left: 880, right: 880, top: 38 };
    h.state.screenHandlers.get("display-metrics-changed")?.();
    await flush();
    await flush();
    const told = placed();
    expect(told.length).toBe(before + 1);
    // The housing is now 160 points on the 1920-point display, so the bar is 160 + 44 + 36 = 240 wide; the window (288) ends where the bar ends.
    expect(told[told.length - 1]).toMatchObject({ x: 288 - 240, width: 240, height: 38 });
    glance.dispose();
  });
});

// Intent: quitting quits (docs/glance.md, "Care"). The app once stayed running on a window the glance drew while it quit.
describe("the glance at quit", () => {
  it("takes its windows down, posts the pop it still owes, and neither draws nor watches again for what follows", async () => {
    const { glance } = await shown("win32");
    const lost = vi.fn();
    glance.pop(NOTICE, lost);
    await flush();
    const made = h.state.windows.length;

    h.state.appHandlers.get("before-quit")?.();
    expect(h.state.windows.every((win) => (win as Fake).destroyed)).toBe(true);
    expect(lost).toHaveBeenCalledTimes(1);

    h.state.appHandlers.get("browser-window-blur")?.();
    h.state.screenHandlers.get("display-metrics-changed")?.();
    glance.update(WORKING);
    await flush();
    await flush();
    expect(h.state.windows).toHaveLength(made);
    // Windows listens for a full-screen program while the glance shows; quit leaves no listener.
    expect(clock.runs).toEqual([]);
  });
});

// Review of the Notch change, item 8: the call's chip (240 by 44, same top centre and window level)
// would overlap the glance, so that display shows the system notification instead.
describe("the call's chip", () => {
  it("keeps the glance off the display that shows it, takes no pop there, and returns when the chip goes", async () => {
    let chip: number | undefined = 1;
    const { glance } = make("win32", { chipDisplay: () => chip });
    glance.setOn(true);
    await flush();
    glance.update(WORKING);
    await flush();
    // Only the second display has a window: none was made for the one under the chip.
    expect(h.state.windows).toHaveLength(1);
    // The pointer is on the first display: no pop, so the system notification posts as usual.
    h.state.cursor = { x: 100, y: 100 };
    expect(glance.pop(NOTICE, vi.fn())).toBe(false);
    chip = undefined;
    glance.redraw();
    await flush();
    expect(h.state.windows).toHaveLength(2);
    glance.dispose();
  });
});

// Review of the Notch change, item 3: a pop names the first mate its notification was from.
describe("a pop's first mate", () => {
  it("is handed to the page as the notification's subtitle", async () => {
    const { glance } = await shown("darwin");
    glance.pop({ ...NOTICE, subtitle: "Harbour crew" }, vi.fn());
    await flush();
    const script = [...(first().webContents.executeJavaScript.mock.calls as unknown[][])]
      .reverse()
      .map(([text]) => String(text))
      .find((text) => text.includes('"pop":{'));
    expect(script).toContain('"from":"Harbour crew"');
    glance.dispose();
  });
});

// Review of the Notch change, item 2: the overlay's key opens the card the newest notification was about,
// and a pop is that notification.
describe("a pop's card for the overlay's key", () => {
  it("is noted when the pop is taken, and not when none is", async () => {
    const { glance } = await shown("darwin");
    glance.pop({ ...NOTICE, cardId: "card-5" }, vi.fn());
    expect(noticed).toEqual(["card-5"]);
    glance.setOn(false);
    glance.pop({ ...NOTICE, cardId: "card-6" }, vi.fn());
    expect(noticed).toEqual(["card-5"]);
    glance.dispose();
  });
});

describe("a full-screen app on a notched Mac hides the glance (docs/glance.md, Hidden)", () => {
  /** The system's menu bar agent window is on the built-in display's strip only while it is up. */
  const shield = {
    up: false,
    reads: 0,
    asked: [] as { x: number; y: number; width: number; height: number }[],
  };
  const spaceRuns: (() => void)[] = [];
  let installs = 0;
  const mac = () =>
    make("darwin", {
      menuBarShields: () => {
        shield.reads += 1;
        const up = shield.up;
        return (strip) => {
          shield.asked.push(strip);
          return up && strip.x === 0;
        };
      },
      watchSpace: (run) => {
        installs += 1;
        spaceRuns.push(run);
        return () => {
          spaceRuns.splice(spaceRuns.indexOf(run), 1);
        };
      },
    });
  const space = () => {
    for (const run of [...spaceRuns]) run();
  };
  const started = async () => {
    const made = mac();
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    return made.glance;
  };

  beforeEach(() => {
    shield.up = false;
    shield.reads = 0;
    shield.asked = [];
    spaceRuns.length = 0;
    installs = 0;
    h.display.internal = true;
    h.state.camera = { left: 800, right: 800, top: 24 };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides the display with the camera housing alone on a Space change and returns on the change back", async () => {
    const glance = await started();
    expect(first().visible).toBe(true);
    shield.up = true;
    space();
    expect(first().visible).toBe(false);
    expect(secondWindow().visible).toBe(true);
    shield.up = false;
    space();
    expect(first().visible).toBe(true);
    glance.dispose();
  });

  it("asks for the display's own top strip: its corner, its width and the menu bar's height", async () => {
    const glance = await started();
    shield.up = true;
    space();
    expect(shield.asked).toContainEqual({ x: 0, y: 0, width: 1920, height: 24 });
    glance.dispose();
  });

  it("keeps the work-area rule alone on a display with no camera housing", async () => {
    h.state.camera = undefined;
    const glance = await started();
    shield.up = true;
    space();
    expect(first().visible).toBe(true);
    expect(shield.asked).toEqual([]);
    glance.dispose();
  });

  it("neither reads the window list nor listens for Space changes on a Mac with no camera housing", async () => {
    h.state.camera = undefined;
    const glance = await started();
    space();
    expect(installs).toBe(0);
    expect(shield.reads).toBe(0);
    glance.dispose();
  });

  it("skips the read and forgets the last one while the work area has no strip, and reads again when it returns", async () => {
    const glance = await started();
    shield.up = true;
    space();
    expect(first().visible).toBe(false);
    shield.reads = 0;
    h.display.workArea.y = 0;
    space();
    expect(shield.reads).toBe(0);
    expect(spaceRuns).toHaveLength(1);
    // The work area has its strip back, but nothing read since: a stale answer would still hide it.
    h.display.workArea.y = 24;
    h.state.appHandlers.get("browser-window-blur")?.();
    await flush();
    expect(first().visible).toBe(true);
    shield.up = false;
    space();
    expect(shield.reads).toBe(1);
    glance.dispose();
  });

  it("neither reads the window list nor listens for Space changes on Windows", async () => {
    const made = make("win32", {
      menuBarShields: () => {
        shield.reads += 1;
        return () => true;
      },
      watchSpace: () => {
        installs += 1;
        return () => {};
      },
    });
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    expect(installs).toBe(0);
    expect(shield.reads).toBe(0);
    made.glance.dispose();
  });

  it("hides when the system's window comes up only after the Space change was heard", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const glance = await started();
    space();
    expect(first().visible).toBe(true);
    shield.up = true;
    vi.advanceTimersByTime(1200);
    expect(first().visible).toBe(false);
    expect(secondWindow().visible).toBe(true);
    glance.dispose();
  });

  it("reads the window list once per event and never on a redraw", async () => {
    const glance = await started();
    shield.reads = 0;
    space();
    expect(shield.reads).toBe(1);
    h.state.appHandlers.get("browser-window-blur")?.();
    await flush();
    expect(shield.reads).toBe(1);
    glance.dispose();
  });

  it("stops listening and drops the delayed read when the switch goes off, and listens once when it is on again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const glance = await started();
    expect(spaceRuns).toHaveLength(1);
    space();
    glance.setOn(false);
    expect(spaceRuns).toHaveLength(0);
    const reads = shield.reads;
    vi.advanceTimersByTime(5000);
    expect(shield.reads).toBe(reads);
    glance.setOn(true);
    glance.setOn(true);
    await flush();
    expect(spaceRuns).toHaveLength(1);
    expect(installs).toBe(2);
    glance.dispose();
  });

  it("makes no second read after dispose", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const glance = await started();
    space();
    glance.dispose();
    const reads = shield.reads;
    vi.advanceTimersByTime(5000);
    expect(shield.reads).toBe(reads);
    expect(spaceRuns).toHaveLength(0);
  });

  it("takes no pop on a shielded display, so the system notification posts", async () => {
    shield.up = true;
    const glance = await started();
    expect(glance.pop(NOTICE, vi.fn())).toBe(false);
    glance.dispose();
  });

  it("posts a pop still waiting to be drawn when full screen starts", async () => {
    const { glance } = mac();
    glance.setOn(true);
    await flush();
    const lost = vi.fn();
    expect(glance.pop(NOTICE, lost)).toBe(true);
    await flush();
    shield.up = true;
    space();
    expect(lost).toHaveBeenCalledTimes(1);
    glance.dispose();
  });
});
