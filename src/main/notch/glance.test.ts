import { beforeEach, describe, expect, it, vi } from "vitest";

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
    fullScreen: false,
    cursor: { x: 100, y: 100 },
    appHandlers: new Map<string, Handler>(),
    powerHandlers: new Map<string, Handler>(),
  };
  const display = {
    id: 1,
    internal: false,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 24, width: 1920, height: 1056 },
  };
  class FakeWindow {
    destroyed = false;
    visible = false;
    ignoring: boolean | undefined;
    shape: unknown;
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
    setBounds() {}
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
  return { state, display, FakeWindow };
});

vi.mock("electron", () => ({
  app: { on: (name: string, handler: () => void) => h.state.appHandlers.set(name, handler) },
  BrowserWindow: h.FakeWindow,
  powerMonitor: {
    on: (name: string, handler: () => void) => h.state.powerHandlers.set(name, handler),
  },
  screen: {
    on: () => {},
    getAllDisplays: () => [h.display],
    getCursorScreenPoint: () => h.state.cursor,
    getDisplayNearestPoint: () => h.display,
  },
}));
vi.mock("../windows", () => ({ appWindows: () => [], markNotchWindow: () => {} }));
vi.mock("../windowsFront", () => ({ fullScreenHeld: () => h.state.fullScreen }));
vi.mock("./guides", () => ({ cameraOn: async () => undefined }));
vi.mock("@shared/i18n/current", () => ({ onLanguageChange: () => () => {} }));

import { NotchGlance } from "./glance";

const WORKING = { at: 1, waiting: 0, working: 2, open: 1, cards: [], tasks: [] };
const NOTICE = { title: "Decision", body: "Pick a harbour\nmore", cardId: "card-1" };

/** The watch's clock, run by hand: what is running, and each tick. */
const clock = { runs: [] as (() => void)[] };

function make(platform: "darwin" | "win32") {
  const openCard = vi.fn();
  const glance = new NotchGlance({
    platform,
    rightToLeft: () => false,
    overlayUp: () => false,
    onOverlay: () => {},
    openCard,
    every: (run) => {
      clock.runs.push(run);
      return () => {
        clock.runs = clock.runs.filter((each) => each !== run);
      };
    },
    openTask: () => {},
  });
  return { glance, openCard };
}

const last = () => h.state.windows.at(-1) as InstanceType<typeof h.FakeWindow>;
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
  h.state.fullScreen = false;
  h.state.appHandlers.clear();
  h.state.powerHandlers.clear();
  clock.runs = [];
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

  it("posts when the screen locks before the pop was drawn, and not when it was", async () => {
    const { glance } = await shown("win32");
    const drawn = vi.fn();
    glance.pop(NOTICE, drawn);
    await flush();
    const lost = vi.fn();
    h.state.draws = "fail";
    glance.pop({ ...NOTICE, cardId: "card-2" }, lost);
    h.state.powerHandlers.get("lock-screen")?.();
    expect(lost).toHaveBeenCalledTimes(1);
    // The first pop reached the screen, so its words were seen and nothing posts for them.
    expect(drawn).not.toHaveBeenCalled();
  });

  it("does not take the notice at all while it would not show", async () => {
    const { glance } = await shown("win32");
    h.state.fullScreen = true;
    expect(glance.pop(NOTICE, vi.fn())).toBe(false);
  });
});

describe("a click names whether the card is this computer's own first mate's", () => {
  it("says so for the pop and not for a row", async () => {
    const { glance, openCard } = await shown("darwin");
    glance.pop(NOTICE, vi.fn());
    await flush();
    last().console?.({ message: "glance:card:card-1" });
    last().console?.({ message: "glance:card:card-7" });
    expect(openCard.mock.calls).toEqual([
      ["card-1", true],
      ["card-7", false],
    ]);
  });
});

describe("on Windows the window never covers a program that holds the screen or catches stray clicks", () => {
  it("hides when a program takes the whole screen, and shows again when it lets go, with no event to hear", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update(WORKING);
    await flush();
    expect(last().visible).toBe(true);
    h.state.fullScreen = true;
    for (const run of clock.runs) run();
    await flush();
    expect(last().visible).toBe(false);
    h.state.fullScreen = false;
    // Hidden, nothing runs; the next thing the glance hears of redraws it.
    for (const run of clock.runs) run();
    await flush();
    expect(last().visible).toBe(false);
    made.glance.update({ ...WORKING, at: 2 });
    await flush();
    expect(last().visible).toBe(true);
    made.glance.dispose();
  });

  it("keeps no timer while nothing is on screen", async () => {
    const made = make("win32");
    made.glance.setOn(true);
    await flush();
    made.glance.update({ ...WORKING, working: 0, open: 0 });
    await flush();
    expect(clock.runs).toHaveLength(0);
  });

  it("passes the page's reported shape to the window and no more", async () => {
    const { glance } = await shown("win32");
    last().console?.({
      message: `glance:shape:${JSON.stringify([{ x: 84, y: 0, width: 120, height: 28 }])}`,
    });
    expect(last().shape).toEqual([{ x: 84, y: 0, width: 120, height: 28 }]);
    glance.dispose();
  });

  it("on a Mac, a hidden window goes back to passing clicks through even if the pointer was on it", async () => {
    const { glance } = await shown("darwin");
    last().console?.({ message: "glance:enter" });
    expect(last().ignoring).toBe(false);
    h.state.powerHandlers.get("lock-screen")?.();
    expect(last().ignoring).toBe(true);
    expect(last().visible).toBe(false);
    glance.dispose();
  });
});
