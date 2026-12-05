import type { BrowserWindow } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const frontWindowsMock = vi.fn<() => BrowserWindow[]>();

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/infinitary-panel-capture-test" },
  BrowserWindow: class {},
}));

vi.mock("../windows", () => ({
  frontWindows: () => frontWindowsMock(),
}));

import { captureDockedPanel } from "./panelCapture";

describe("captureDockedPanel guards", () => {
  beforeEach(() => {
    frontWindowsMock.mockReset();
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
});
