import { readFile } from "node:fs/promises";
import { writePrivate } from "@core/devices/identity";
import { z } from "zod";

/**
 * The main window's size, place and maximized state, kept across starts
 * (issue #919): saved each time they change, read once at start, and fitted
 * to the screens connected when a main window is made.
 */

/** A rectangle in Electron's desktop-wide coordinates, which span every screen. */
export type Rect = { x: number; y: number; width: number; height: number };

/** The farthest a coordinate or a size may reach: well beyond any desktop of screens. */
const FARTHEST = 100_000;

/**
 * What this computer keeps. `x` and `y` are absent where Chromium draws on
 * Wayland, which lets no app read or set its window's position. A maximized
 * window keeps the bounds it returns to when un-maximized.
 */
export const windowPlaceSchema = z.object({
  x: z.number().int().min(-FARTHEST).max(FARTHEST).optional(),
  y: z.number().int().min(-FARTHEST).max(FARTHEST).optional(),
  width: z.number().int().min(1).max(FARTHEST),
  height: z.number().int().min(1).max(FARTHEST),
  maximized: z.boolean(),
});

export type WindowPlace = z.infer<typeof windowPlaceSchema>;

/** Where a new main window opens: its bounds, without a position where none is known. */
export type Placed = {
  bounds: { width: number; height: number; x?: number; y?: number };
  maximized: boolean;
};

/** The height of the strip at a window's top a person grabs to move it. */
export const TITLE_BAR = 32;
/** How much of that strip must lie on one screen for a person to grab it. */
export const GRAB_WIDTH = 64;

function overlapArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function distance(a: Rect, b: Rect): number {
  const dx = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), 0);
  const dy = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height), 0);
  return Math.hypot(dx, dy);
}

/** Whether the window's title bar lies on a work area, wide enough to grab. */
function grabbable(window: Rect, areas: readonly Rect[]): boolean {
  return areas.some(
    (area) =>
      window.y >= area.y &&
      window.y + TITLE_BAR <= area.y + area.height &&
      Math.min(window.x + window.width, area.x + area.width) - Math.max(window.x, area.x) >=
        GRAB_WIDTH,
  );
}

/** Moves `start` into [low, low + room - size], or to `low` when the size fills the room. */
function within(start: number, size: number, low: number, room: number): number {
  return low + Math.min(Math.max(start - low, 0), Math.max(room - size, 0));
}

/**
 * Where a window saved as `saved` opens on the screens connected now, given
 * their work areas (each screen less its taskbar, Dock or top bar), the
 * primary screen's first. A window whose title bar a person can still grab
 * opens where it was, even across two screens, unless it is larger than the
 * screen it overlaps most and reaches off every screen. Any other goes to the
 * screen it overlaps most, or the nearest, shrunk only to fit that screen and
 * never below `smallest`, and moved just far enough to lie on it.
 */
export function placeOnScreens(
  saved: WindowPlace,
  workAreas: readonly Rect[],
  smallest: { width: number; height: number },
): Placed {
  const { maximized } = saved;
  const primary = workAreas[0];
  if (saved.x === undefined || saved.y === undefined || !primary) {
    const fitted = (size: number, room: number | undefined, least: number) =>
      Math.max(least, room === undefined ? size : Math.min(size, room));
    return {
      bounds: {
        width: fitted(saved.width, primary?.width, smallest.width),
        height: fitted(saved.height, primary?.height, smallest.height),
      },
      maximized,
    };
  }
  const window: Rect = { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
  let best = primary;
  for (const area of workAreas) {
    const nearer =
      overlapArea(window, area) > overlapArea(window, best) ||
      (overlapArea(window, best) === 0 && distance(window, area) < distance(window, best));
    if (nearer) best = area;
  }
  // A window larger than its screen that reaches off every screen, as after
  // a resolution or scaling drop, would put its far edges, where Windows and
  // Linux draw its own buttons, out of reach: it shrinks to fit instead.
  const shown = workAreas.reduce((sum, area) => sum + overlapArea(window, area), 0);
  const tooLarge =
    (window.width > best.width || window.height > best.height) &&
    shown < window.width * window.height;
  if (grabbable(window, workAreas) && !tooLarge) return { bounds: window, maximized };
  const width = Math.max(smallest.width, Math.min(window.width, best.width));
  const height = Math.max(smallest.height, Math.min(window.height, best.height));
  return {
    bounds: {
      x: within(window.x, width, best.x, best.width),
      y: within(window.y, height, best.y, best.height),
      width,
      height,
    },
    maximized,
  };
}

/**
 * The saved place, in one file of this computer's own, whichever first mate
 * the window follows: it belongs to this computer's screens. The one writer
 * of that file. It is read once, before the first window is made, since
 * making a window waits for no file; a window made later in the same run
 * opens where this run last saved. A file that cannot be read is a new
 * profile's: no place.
 */
export class WindowPlaceFile {
  private constructor(
    private readonly path: string,
    private place: WindowPlace | null,
  ) {}

  static async open(path: string): Promise<WindowPlaceFile> {
    try {
      return new WindowPlaceFile(
        path,
        windowPlaceSchema.parse(JSON.parse(await readFile(path, "utf8"))),
      );
    } catch {
      return new WindowPlaceFile(path, null);
    }
  }

  read(): WindowPlace | null {
    return this.place;
  }

  save(place: WindowPlace): void {
    this.place = place;
    try {
      // Written whole to a new file, then renamed over the old one, so a
      // start never reads a half-written place, and before this returns, so
      // a place saved as the window closes is on disk before the app quits.
      writePrivate(this.path, JSON.stringify(place));
    } catch (error) {
      // The window keeps its place for this run.
      console.warn(`[window place] could not save: ${(error as Error).message}`);
    }
  }
}

/** How long a window's place rests before it is saved, in milliseconds: one write per drag, not one per step. */
export const SAVE_AFTER_MS = 500;

/** A main window as far as following its place reads it. */
export type PlacedWindow = {
  on(event: "move" | "resize" | "maximize" | "unmaximize" | "close", listener: () => void): unknown;
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isFullScreen(): boolean;
  isMaximized(): boolean;
  getNormalBounds(): Rect;
};

/**
 * Saves the window's place each time it changes, once it rests, and at once
 * as the window closes. It saves as the place changes rather than at quit:
 * a restart for an update may end the app without closing its window
 * (issue #919). A minimized or full-screen window saves nothing, so its last
 * ordinary or maximized place stays. `positioned` is false where Chromium
 * draws on Wayland, whose windows report no real position.
 */
export function followWindowPlace(
  win: PlacedWindow,
  file: Pick<WindowPlaceFile, "save">,
  positioned: boolean,
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let written = "";
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const { x, y, width, height } = win.getNormalBounds();
    const place: WindowPlace = {
      ...(positioned ? { x: Math.round(x), y: Math.round(y) } : {}),
      width: Math.round(width),
      height: Math.round(height),
      maximized: win.isMaximized(),
    };
    const text = JSON.stringify(place);
    if (text === written) return;
    written = text;
    file.save(place);
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_AFTER_MS);
  };
  for (const event of ["move", "resize", "maximize", "unmaximize"] as const) win.on(event, soon);
  win.on("close", save);
}
