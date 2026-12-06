import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encodePng } from "../../../tests/e2e/pictureFixtures";

const frontWindowsMock = vi.fn<() => BrowserWindow[]>();
const onRenderLoad = vi.fn<() => void>();
const userDataRoot = mkdtempSync(join(tmpdir(), "infinitary-panel-capture-test-"));
const validShotPng = encodePng(24, 12, () => [16, 20, 32]);

vi.mock("electron", () => ({
  app: { getPath: () => userDataRoot },
  BrowserWindow: class {
    destroyed = false;
    webContents = {
      executeJavaScript: vi.fn().mockResolvedValue(240),
      debugger: {
        attached: false,
        attach() {
          this.attached = true;
        },
        isAttached() {
          return this.attached;
        },
        detach() {
          this.attached = false;
        },
        sendCommand: vi.fn().mockResolvedValue({ data: validShotPng.toString("base64") }),
      },
    };
    async loadFile() {
      onRenderLoad();
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

vi.mock("../windows", () => ({
  frontWindows: () => frontWindowsMock(),
}));

import { captureDockedPanel } from "./panelCapture";

describe("captureDockedPanel guards", () => {
  beforeEach(() => {
    frontWindowsMock.mockReset();
    onRenderLoad.mockReset();
  });

  afterAll(() => {
    rmSync(userDataRoot, { recursive: true, force: true });
  });

  it("returns no-window without calling the renderer when no app window exists", async () => {
    frontWindowsMock.mockReturnValue([]);
    await expect(captureDockedPanel({ panelId: "mac-resources", theme: "dark" })).resolves.toEqual({
      kind: "no-window",
    });
  });

  it("returns no-window when every returned window is already destroyed", async () => {
    const executeJavaScript = vi.fn();
    frontWindowsMock.mockReturnValue([
      {
        isDestroyed: () => true,
        webContents: { executeJavaScript },
      } as unknown as BrowserWindow,
    ]);
    await expect(captureDockedPanel({ panelId: "mac-resources", theme: "dark" })).resolves.toEqual({
      kind: "no-window",
    });
    expect(executeJavaScript).not.toHaveBeenCalled();
  });

  it("returns not-on-screen when an open window has no matching panel element", async () => {
    const executeJavaScript = vi.fn().mockResolvedValue(null);
    frontWindowsMock.mockReturnValue([
      {
        isDestroyed: () => false,
        webContents: { executeJavaScript },
      } as unknown as BrowserWindow,
    ]);
    await expect(captureDockedPanel({ panelId: "mac-resources", theme: "dark" })).resolves.toEqual({
      kind: "not-on-screen",
    });
    expect(executeJavaScript).toHaveBeenCalledOnce();
  });

  it("returns no-window if the app window is destroyed while measuring the panel", async () => {
    let destroyed = false;
    const executeJavaScript = vi.fn().mockImplementation(async () => {
      destroyed = true;
      throw new Error("Object has been destroyed");
    });
    frontWindowsMock.mockReturnValue([
      {
        isDestroyed: () => destroyed,
        webContents: { executeJavaScript },
      } as unknown as BrowserWindow,
    ]);
    await expect(captureDockedPanel({ panelId: "mac-resources", theme: "dark" })).resolves.toEqual({
      kind: "no-window",
    });
  });

  it("returns no-window if the app window closes while the hidden screenshot is rendering", async () => {
    let destroyed = false;
    let call = 0;
    const executeJavaScript = vi.fn().mockImplementation(async () => {
      call += 1;
      if (call <= 2) return { width: 240, height: 120, pending: false };
      return {
        html: '<section data-side-panel="mac-resources"></section>',
        css: "",
        width: 240,
        height: 120,
        frames: [],
        colorTheme: null,
        colorSheet: null,
      };
    });
    onRenderLoad.mockImplementation(() => {
      destroyed = true;
    });
    frontWindowsMock.mockReturnValue([
      {
        isDestroyed: () => destroyed,
        getPosition: () => [0, 0],
        webContents: {
          executeJavaScript,
          mainFrame: { framesInSubtree: [] },
        },
      } as unknown as BrowserWindow,
    ]);
    await expect(captureDockedPanel({ panelId: "mac-resources", theme: "dark" })).resolves.toEqual({
      kind: "no-window",
    });
    expect(onRenderLoad).toHaveBeenCalledOnce();
  });
});
