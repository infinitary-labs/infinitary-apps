import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where the hidden capture copy is placed: on the display `screen.getDisplayMatching`
 * picks for the live window, so a window on or straddling a secondary display
 * draws its picture at the scale of the display the window belongs to. These
 * stand in for Electron's screen and windows; the capture's own scripts run
 * against fakes that report one docked panel.
 */

const mocks = vi.hoisted(() => ({
  userData: "",
  windows: [] as unknown[],
  shots: [] as { options: Record<string, unknown> }[],
  png: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
  displays: [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1280, height: 832 },
      workArea: { x: 0, y: 0, width: 1280, height: 832 },
      scaleFactor: 2,
    },
    {
      id: 3,
      bounds: { x: -1920, y: -1080, width: 1920, height: 1080 },
      workArea: { x: -1920, y: -1080, width: 1920, height: 1080 },
      scaleFactor: 1,
    },
  ],
}));

const matchingDisplay = (bounds: { x: number; y: number; width: number; height: number }) => {
  let best = mocks.displays[0];
  if (!best) throw new Error("no stand-in displays");
  let bestArea = 0;
  for (const display of mocks.displays) {
    const overlapX = Math.max(
      0,
      Math.min(bounds.x + bounds.width, display.bounds.x + display.bounds.width) -
        Math.max(bounds.x, display.bounds.x),
    );
    const overlapY = Math.max(
      0,
      Math.min(bounds.y + bounds.height, display.bounds.y + display.bounds.height) -
        Math.max(bounds.y, display.bounds.y),
    );
    const area = overlapX * overlapY;
    if (area > bestArea) {
      best = display;
      bestArea = area;
    }
  }
  return best;
};

vi.mock("electron", () => ({
  app: { getPath: () => mocks.userData },
  BrowserWindow: class {
    readonly options: Record<string, unknown>;
    private destroyed = false;
    readonly webContents: {
      debugger: {
        attach: () => void;
        detach: () => void;
        isAttached: () => boolean;
        sendCommand: () => Promise<{ data: string }>;
      };
      executeJavaScript: () => Promise<number>;
    };
    readonly loadFile = async () => {};

    constructor(options: Record<string, unknown>) {
      this.options = options;
      mocks.shots.push(this);
      let attached = false;
      this.webContents = {
        debugger: {
          attach: () => {
            attached = true;
          },
          detach: () => {
            attached = false;
          },
          isAttached: () => attached,
          sendCommand: async () => ({ data: mocks.png.toString("base64") }),
        },
        executeJavaScript: async () => 280,
      };
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    destroy(): void {
      this.destroyed = true;
    }
  },
  screen: {
    getDisplayMatching: (bounds: { x: number; y: number; width: number; height: number }) =>
      matchingDisplay(bounds),
  },
}));

vi.mock("@core/platform", () => ({
  hostPlatformProfile: () => ({ mac: false, windows: true, linux: false }),
}));

vi.mock("../windows", () => ({ frontWindows: () => mocks.windows }));

vi.mock("./pageProtocol", () => ({ pngSize: () => ({ width: 280, height: 120 }) }));

const { captureDockedPanel } = await import("./panelCapture");

const userData = mkdtempSync(join(tmpdir(), "panel-capture-test-"));
mocks.userData = userData;

afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

const snapshot = {
  html: '<section data-side-panel="tokyo-clock">Tokyo</section>',
  css: "[data-side-panel]{width:280px;height:120px}",
  width: 280,
  height: 120,
  frames: [],
  colorTheme: null,
  colorSheet: null,
};

function anchorOn(bounds: { x: number; y: number; width: number; height: number }) {
  return {
    getBounds: () => bounds,
    getPosition: () => [bounds.x, bounds.y],
    isDestroyed: () => false,
    webContents: {
      executeJavaScript: async (script: string) => {
        if (script.includes("const panelId = ")) return snapshot;
        return { width: 280, height: 120, pending: false };
      },
      mainFrame: { framesInSubtree: [] },
    },
  };
}

const offscreenOf = (options: Record<string, unknown>) =>
  (options.webPreferences as { offscreen?: unknown } | undefined)?.offscreen;

const shotOptions = () => {
  const shot = mocks.shots[0];
  if (!shot) throw new Error("the capture created no hidden copy");
  return shot.options;
};

beforeEach(() => {
  mocks.shots.length = 0;
  mocks.windows.length = 0;
});

describe("captureDockedPanel display placement", () => {
  it("places the hidden copy on a secondary display at that display's origin and scale", async () => {
    mocks.windows.push(anchorOn({ x: -1920, y: -1080, width: 1920, height: 1080 }));
    const shot = await captureDockedPanel({ panelId: "tokyo-clock", theme: "dark" });
    expect(shot).not.toBeNull();
    expect(mocks.shots).toHaveLength(1);
    const options = shotOptions();
    expect(options.x).toBe(-1920);
    expect(options.y).toBe(-1080);
    expect(offscreenOf(options)).toEqual({ deviceScaleFactor: 1 });
  });

  it("uses the matching display, not the window's top-left, when the window straddles two displays", async () => {
    // Most of the window lies on the built-in display; its top-left corner lies on the secondary.
    mocks.windows.push(anchorOn({ x: -500, y: -40, width: 1200, height: 360 }));
    await captureDockedPanel({ panelId: "tokyo-clock", theme: "light" });
    expect(mocks.shots).toHaveLength(1);
    const options = shotOptions();
    expect(options.x).toBe(0);
    expect(options.y).toBe(0);
    expect(offscreenOf(options)).toEqual({ deviceScaleFactor: 2 });
  });

  it("still places the copy on the matching secondary display when the window sits past its edge", async () => {
    mocks.windows.push(anchorOn({ x: -2500, y: -500, width: 800, height: 600 }));
    await captureDockedPanel({ panelId: "tokyo-clock", theme: "dark" });
    expect(mocks.shots).toHaveLength(1);
    const options = shotOptions();
    expect(options.x).toBe(-1920);
    expect(options.y).toBe(-1080);
    expect(offscreenOf(options)).toEqual({ deviceScaleFactor: 1 });
  });
});
