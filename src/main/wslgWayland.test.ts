import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import {
  hasWaylandSocket,
  relaunchWindowOnWayland,
  startsWindowOnWayland,
  WAYLAND_WINDOW_SWITCH,
  WSLG_VERSIONS_FILE,
  waylandWindowArgs,
} from "./wslgWayland";

// The user's report: the mouse cursor was invisible in Infinitary's window on WSLg while hover
// highlights followed it. WSLg has a Wayland compositor but names no Wayland session, so Chromium
// chooses X11, whose WSLg windows hide the cursor; a Wayland window keeps it (microsoft/wslg#1460).

const wslgWindow = {
  platform: "linux" as const,
  chromiumPlatform: "x11",
  argv: ["/opt/infinitary/infinitary"],
  env: { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_RUNTIME_DIR: "/run/user/1000" },
  hidden: false,
  wslg: true,
  waylandSocket: true,
};

describe("starting a window on Wayland under WSLg", () => {
  it("restarts a visible X11 window under WSLg on Wayland", () => {
    expect(startsWindowOnWayland(wslgWindow)).toBe(true);
    expect(waylandWindowArgs(wslgWindow.argv)).toEqual([
      "/opt/infinitary/infinitary",
      WAYLAND_WINDOW_SWITCH,
    ]);
    expect(waylandWindowArgs(["/usr/bin/electron", "--no-sandbox", "/app"])).toEqual([
      "/usr/bin/electron",
      "--no-sandbox",
      "/app",
      WAYLAND_WINDOW_SWITCH,
    ]);
  });

  it("keeps the display system for hidden windows, Wayland, other systems and no WSLg", () => {
    expect(startsWindowOnWayland({ ...wslgWindow, hidden: true })).toBe(false);
    expect(startsWindowOnWayland({ ...wslgWindow, chromiumPlatform: "wayland" })).toBe(false);
    expect(startsWindowOnWayland({ ...wslgWindow, platform: "darwin" })).toBe(false);
    expect(startsWindowOnWayland({ ...wslgWindow, wslg: false })).toBe(false);
    expect(startsWindowOnWayland({ ...wslgWindow, waylandSocket: false })).toBe(false);
  });

  it("keeps X11 where the person named it on the command line or in Electron's hint", () => {
    for (const argv of [
      ["/opt/infinitary/infinitary", "--ozone-platform=x11"],
      ["/opt/infinitary/infinitary", "--ozone-platform=wayland"],
      ["/opt/infinitary/infinitary", "--ozone-platform-hint=wayland"],
    ]) {
      expect(startsWindowOnWayland({ ...wslgWindow, argv }), argv.join(" ")).toBe(false);
    }
    expect(
      startsWindowOnWayland({
        ...wslgWindow,
        env: { ...wslgWindow.env, ELECTRON_OZONE_PLATFORM_HINT: "x11" },
      }),
    ).toBe(false);
  });

  it("replaces this process with the Wayland start only when WSLg's socket is there", async () => {
    const root = scratchDir("infinitary-wslg-wayland-");
    const runtime = join(root, "runtime");
    mkdirSync(runtime);
    const socket = join(runtime, "wayland-0");
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, () => resolve());
    });
    try {
      expect(WSLG_VERSIONS_FILE).toBe("/mnt/wslg/versions.txt");
      const env = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_RUNTIME_DIR: runtime };
      expect(hasWaylandSocket(env)).toBe(true);
      expect(hasWaylandSocket({ ...env, XDG_RUNTIME_DIR: join(root, "missing") })).toBe(false);
      const calls: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
      const execve = (file: string, args: readonly string[], next: NodeJS.ProcessEnv) => {
        calls.push({ file, args, env: next });
        return undefined as never;
      };
      relaunchWindowOnWayland({
        platform: "linux",
        chromiumPlatform: "x11",
        argv: ["/opt/infinitary/infinitary", "--no-sandbox"],
        env,
        hidden: false,
        wslg: true,
        execPath: "/opt/infinitary/infinitary",
        execve,
      });
      expect(calls).toEqual([
        {
          file: "/opt/infinitary/infinitary",
          args: ["/opt/infinitary/infinitary", "--no-sandbox", WAYLAND_WINDOW_SWITCH],
          env,
        },
      ]);
      relaunchWindowOnWayland({
        platform: "linux",
        chromiumPlatform: "x11",
        argv: ["/opt/infinitary/infinitary"],
        env,
        hidden: true,
        wslg: true,
        execPath: "/opt/infinitary/infinitary",
        execve,
      });
      expect(calls).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
