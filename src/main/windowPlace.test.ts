import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import {
  followWindowPlace,
  type PlacedWindow,
  placeOnScreens,
  type Rect,
  SAVE_AFTER_MS,
  WindowPlaceFile,
} from "./windowPlace";

/**
 * The main window keeps its size, place and maximized state across starts,
 * on a screen still connected (issue #919: one remembered place, fitted to the
 * screens connected at start).
 */

// Work areas as Electron reports them: each screen less its taskbar, Dock or top bar.
/** A 1920 × 1080 laptop screen with a 48-pixel taskbar at the bottom. */
const LAPTOP: Rect = { x: 0, y: 0, width: 1920, height: 1032 };
/** A 2560 × 1440 monitor to the laptop's right, with no panel. */
const MONITOR_RIGHT: Rect = { x: 1920, y: 0, width: 2560, height: 1440 };
/** The same monitor to the laptop's left and 200 pixels higher. */
const MONITOR_LEFT: Rect = { x: -2560, y: -200, width: 2560, height: 1440 };
/** A 1440 × 900 Mac screen less its 25-pixel menu bar. */
const MAC_SCREEN: Rect = { x: 0, y: 25, width: 1440, height: 875 };
/** An 800 × 600 remote desktop, smaller than the smallest window. */
const SMALL_REMOTE: Rect = { x: 0, y: 0, width: 800, height: 600 };

describe("where a saved window opens", () => {
  it("reopens on the monitor it was left on", () => {
    const saved = { x: 2100, y: 100, width: 1300, height: 900, maximized: false };
    expect(placeOnScreens(saved, [LAPTOP, MONITOR_RIGHT], SMALLEST_WINDOW)).toEqual({
      bounds: { x: 2100, y: 100, width: 1300, height: 900 },
      maximized: false,
    });
  });

  it("reopens across two screens while its title bar can be grabbed", () => {
    const saved = { x: 1500, y: 200, width: 1000, height: 700, maximized: false };
    expect(placeOnScreens(saved, [LAPTOP, MONITOR_RIGHT], SMALLEST_WINDOW).bounds).toEqual({
      x: 1500,
      y: 200,
      width: 1000,
      height: 700,
    });
  });

  it("reopens on a monitor to the left, at negative coordinates", () => {
    const saved = { x: -2000, y: -100, width: 1200, height: 800, maximized: false };
    expect(placeOnScreens(saved, [LAPTOP, MONITOR_LEFT], SMALLEST_WINDOW).bounds).toEqual({
      x: -2000,
      y: -100,
      width: 1200,
      height: 800,
    });
  });

  it("moves onto the laptop, at its size, once its monitor is unplugged", () => {
    const saved = { x: 2100, y: 100, width: 1300, height: 900, maximized: false };
    // 2100 lies past the laptop's right edge; 1920 - 1300 = 620 is the farthest right it fits.
    expect(placeOnScreens(saved, [LAPTOP], SMALLEST_WINDOW).bounds).toEqual({
      x: 620,
      y: 100,
      width: 1300,
      height: 900,
    });
  });

  it("shrinks to the screen when it was larger than the screen left", () => {
    const saved = { x: 2100, y: 0, width: 2400, height: 1400, maximized: false };
    expect(placeOnScreens(saved, [LAPTOP], SMALLEST_WINDOW).bounds).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1032,
    });
  });

  it("shrinks to fit after the screen's resolution drops, though its title bar is on it", () => {
    // Left at 2400 × 1300 on a larger desktop; the same screen now gives 1920 × 1032.
    const saved = { x: 100, y: 100, width: 2400, height: 1300, maximized: false };
    expect(placeOnScreens(saved, [LAPTOP], SMALLEST_WINDOW).bounds).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1032,
    });
  });

  it("stays across two screens when wider than either but shown whole", () => {
    const saved = { x: 1000, y: 0, width: 3000, height: 1000, maximized: false };
    expect(placeOnScreens(saved, [LAPTOP, MONITOR_RIGHT], SMALLEST_WINDOW).bounds).toEqual({
      x: 1000,
      y: 0,
      width: 3000,
      height: 1000,
    });
  });

  it("moves below a top bar that would cover its title bar", () => {
    const saved = { x: 100, y: 0, width: 1200, height: 800, maximized: false };
    expect(placeOnScreens(saved, [MAC_SCREEN], SMALLEST_WINDOW).bounds).toEqual({
      x: 100,
      y: 25,
      width: 1200,
      height: 800,
    });
  });

  it("opens at the smallest size at the top left of a screen smaller than that", () => {
    const saved = { x: 2000, y: 0, width: 1200, height: 800, maximized: false };
    expect(placeOnScreens(saved, [SMALL_REMOTE], SMALLEST_WINDOW).bounds).toEqual({
      x: 0,
      y: 0,
      width: 960,
      height: 640,
    });
  });

  it("keeps a maximized window maximized, with the bounds it un-maximizes to", () => {
    const saved = { x: 2100, y: 100, width: 1300, height: 900, maximized: true };
    expect(placeOnScreens(saved, [LAPTOP, MONITOR_RIGHT], SMALLEST_WINDOW)).toEqual({
      bounds: { x: 2100, y: 100, width: 1300, height: 900 },
      maximized: true,
    });
  });

  it("opens with no position, sized to the primary screen, when none was saved (Wayland)", () => {
    expect(
      placeOnScreens(
        { width: 2400, height: 900, maximized: false },
        [LAPTOP, MONITOR_RIGHT],
        SMALLEST_WINDOW,
      ),
    ).toEqual({ bounds: { width: 1920, height: 900 }, maximized: false });
  });
});

describe("the saved place's file", () => {
  it("is read back by a later start", async () => {
    const path = join(scratchDir("window-place"), "window-place.json");
    (await WindowPlaceFile.open(path)).save({
      x: 2100,
      y: 100,
      width: 1300,
      height: 900,
      maximized: true,
    });
    expect((await WindowPlaceFile.open(path)).read()).toEqual({
      x: 2100,
      y: 100,
      width: 1300,
      height: 900,
      maximized: true,
    });
  });

  it("reads as nothing saved when missing, cut short or out of range", async () => {
    const dir = scratchDir("window-place-unreadable");
    expect((await WindowPlaceFile.open(join(dir, "missing.json"))).read()).toBeNull();
    const cut = join(dir, "cut.json");
    writeFileSync(cut, '{"x":2100,"y":100,"wid');
    expect((await WindowPlaceFile.open(cut)).read()).toBeNull();
    const zero = join(dir, "zero.json");
    writeFileSync(zero, '{"x":0,"y":0,"width":0,"height":900,"maximized":false}');
    expect((await WindowPlaceFile.open(zero)).read()).toBeNull();
  });
});

/** A main window as the follower reads it, whose state a test sets and whose events it sends. */
function standInWindow() {
  const events = new EventEmitter();
  const state = {
    normal: { x: 680, y: 400, width: 1200, height: 800 },
    maximized: false,
    minimized: false,
    fullScreen: false,
  };
  const win: PlacedWindow = {
    on: (event, listener) => events.on(event, listener),
    isDestroyed: () => false,
    isMinimized: () => state.minimized,
    isFullScreen: () => state.fullScreen,
    isMaximized: () => state.maximized,
    getNormalBounds: () => state.normal,
  };
  return { win, state, send: (event: string) => events.emit(event) };
}

describe("following the window's place", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const savedText = (path: string) => readFileSync(path, "utf8");

  it("saves once the window rests after a drag, not at each step", async () => {
    const path = join(scratchDir("window-place-follow"), "window-place.json");
    const { win, state, send } = standInWindow();
    followWindowPlace(win, await WindowPlaceFile.open(path), true);
    for (const x of [700, 900, 1500, 2100]) {
      state.normal = { ...state.normal, x, y: 100 };
      send("move");
      vi.advanceTimersByTime(100);
    }
    expect((await WindowPlaceFile.open(path)).read()).toBeNull();
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    expect((await WindowPlaceFile.open(path)).read()).toEqual({
      x: 2100,
      y: 100,
      width: 1200,
      height: 800,
      maximized: false,
    });
  });

  it("saves a resize and a maximize, keeping the bounds it un-maximizes to", async () => {
    const path = join(scratchDir("window-place-follow"), "window-place.json");
    const { win, state, send } = standInWindow();
    followWindowPlace(win, await WindowPlaceFile.open(path), true);
    state.normal = { x: 680, y: 400, width: 1400, height: 900 };
    send("resize");
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    state.maximized = true;
    send("maximize");
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    expect((await WindowPlaceFile.open(path)).read()).toEqual({
      x: 680,
      y: 400,
      width: 1400,
      height: 900,
      maximized: true,
    });
  });

  it("keeps the last place while the window is minimized or full screen", async () => {
    const path = join(scratchDir("window-place-follow"), "window-place.json");
    const { win, state, send } = standInWindow();
    followWindowPlace(win, await WindowPlaceFile.open(path), true);
    send("move");
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    const before = savedText(path);
    state.minimized = true;
    state.normal = { x: 0, y: 0, width: 160, height: 28 };
    send("resize");
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    send("close");
    expect(savedText(path)).toBe(before);
    state.minimized = false;
    state.fullScreen = true;
    state.normal = { x: 0, y: 0, width: 2560, height: 1440 };
    send("resize");
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    expect(savedText(path)).toBe(before);
  });

  it("saves at once as the window closes, without waiting for it to rest", async () => {
    const path = join(scratchDir("window-place-follow"), "window-place.json");
    const { win, state, send } = standInWindow();
    followWindowPlace(win, await WindowPlaceFile.open(path), true);
    state.normal = { x: 200, y: 150, width: 1000, height: 700 };
    send("move");
    send("close");
    expect((await WindowPlaceFile.open(path)).read()).toEqual({
      x: 200,
      y: 150,
      width: 1000,
      height: 700,
      maximized: false,
    });
  });

  it("saves no position where the window reports none (Wayland)", async () => {
    const path = join(scratchDir("window-place-follow"), "window-place.json");
    const { win, state, send } = standInWindow();
    followWindowPlace(win, await WindowPlaceFile.open(path), false);
    state.normal = { x: 0, y: 0, width: 1400, height: 900 };
    send("resize");
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    expect((await WindowPlaceFile.open(path)).read()).toEqual({
      width: 1400,
      height: 900,
      maximized: false,
    });
  });
});
