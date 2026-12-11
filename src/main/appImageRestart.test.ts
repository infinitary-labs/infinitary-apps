import { describe, expect, it } from "vitest";
import { envForReplacedAppImage, relaunchInstalledCopy } from "./appImageRestart";

// #697: an AppImage update must start the replaced file from this process,
// after this process has ended, and without the old mount in its environment.
// Electron's relaunch helper starts the file with no_new_privs, so its
// setuid fusermount cannot mount it.

/** The Linux default search path, the one a program uses when none is set. */
const LINUX_DEFAULT_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

function underMount(entry: string, mount: string): boolean {
  const root = mount.replace(/\/+$/, "");
  if (root === "") return false;
  return entry === root || entry.startsWith(`${root}/`);
}

describe("a replaced AppImage starts without the old mount", () => {
  it("drops the old runtime names and the old mount's search paths", () => {
    const mount = "/tmp/.mount_abc";
    const next = envForReplacedAppImage(
      {
        APPDIR: mount,
        APPIMAGE: "/tmp/old.AppImage",
        ARGV0: "old",
        OWD: mount,
        PATH: `${mount}/usr/bin:/usr/bin`,
        LD_LIBRARY_PATH: `${mount}/usr/lib:/usr/lib`,
        DISPLAY: ":0",
        HOME: "/home/person",
      },
      mount,
    );
    expect(next.APPDIR).toBeUndefined();
    expect(next.APPIMAGE).toBeUndefined();
    expect(next.ARGV0).toBeUndefined();
    expect(next.OWD).toBeUndefined();
    expect(next.PATH).toBe("/usr/bin");
    expect(next.LD_LIBRARY_PATH).toBe("/usr/lib");
    expect(next.DISPLAY).toBe(":0");
    expect(next.HOME).toBe("/home/person");
  });

  it("keeps a sibling whose name only starts with the mount's name", () => {
    const next = envForReplacedAppImage(
      { PATH: "/tmp/.mount_abc2/bin:/usr/bin", APPDIR: "/tmp/.mount_abc" },
      "/tmp/.mount_abc",
    );
    expect(next.PATH).toBe("/tmp/.mount_abc2/bin:/usr/bin");
  });

  it("uses the Linux default path when the old mount was the whole path", () => {
    const next = envForReplacedAppImage(
      { PATH: "/tmp/.mount_abc/usr/bin", LD_LIBRARY_PATH: "/tmp/.mount_abc/usr/lib" },
      "/tmp/.mount_abc",
    );
    expect(next.PATH).toBe(LINUX_DEFAULT_PATH);
    expect(next.LD_LIBRARY_PATH).toBeUndefined();
  });

  // The rule is about every path string, not a closed set, and no prover
  // reads this language, so a seeded loop checks it. Seed 697, 400 cases.
  it("never leaves the old mount in the environment it starts with", () => {
    let state = 697;
    const nextRandom = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: readonly T[]): T => {
      const item = items[Math.floor(nextRandom() * items.length)];
      if (item === undefined) throw new Error("empty pick");
      return item;
    };
    const mounts = ["/tmp/.mount_abc", "/opt/old", "/tmp/.mount_abc/", "/"];
    const extras = [
      "",
      "/usr/bin",
      "/usr/lib",
      "/home/person/bin",
      "/tmp/.mount_abc2/bin",
      "relative",
    ];
    for (let i = 0; i < 400; i++) {
      const mount = pick(mounts);
      const path = [pick(extras), `${mount.replace(/\/+$/, "")}/usr/bin`, pick(extras)].join(":");
      const libs = [pick(extras), `${mount.replace(/\/+$/, "")}/usr/lib`].join(":");
      const env: NodeJS.ProcessEnv = {
        APPDIR: mount,
        APPIMAGE: "/tmp/old.AppImage",
        ARGV0: "old",
        OWD: mount,
        PATH: path,
        LD_LIBRARY_PATH: libs,
        DISPLAY: ":0",
      };
      const started = envForReplacedAppImage(env, mount);
      expect(started.APPDIR).toBeUndefined();
      expect(started.APPIMAGE).toBeUndefined();
      expect(started.ARGV0).toBeUndefined();
      expect(started.OWD).toBeUndefined();
      expect(started.DISPLAY).toBe(":0");
      for (const entry of (started.PATH ?? "").split(":")) {
        expect(entry === "" || !underMount(entry, mount)).toBe(true);
      }
      for (const entry of (started.LD_LIBRARY_PATH ?? "").split(":")) {
        expect(entry === "" || !underMount(entry, mount)).toBe(true);
      }
      for (const entry of path.split(":")) {
        if (entry !== "" && !underMount(entry, mount)) {
          expect((started.PATH ?? "").split(":")).toContain(entry);
        }
      }
    }
  });
});

describe("an AppImage restart does not use Electron's relaunch helper", () => {
  it("starts the file itself on Linux and leaves Electron's relaunch uncalled", () => {
    const seen: string[] = [];
    const choice = relaunchInstalledCopy({
      platform: "linux",
      isolated: false,
      execPath: "/bin/sh",
      args: ["-c", "true"],
      env: { PATH: "/usr/bin:/bin" },
      pid: 1,
      electronRelaunch: () => seen.push("electron"),
      spawnImpl: ((command: string) => {
        seen.push(command);
        return { on: () => {}, unref: () => {} };
      }) as never,
    });
    expect(choice).toBe("appimage");
    expect(seen).toEqual(["/bin/sh"]);
  });

  it("uses Electron's relaunch when the copy is not an AppImage", () => {
    const seen: string[] = [];
    const choice = relaunchInstalledCopy({
      platform: "linux",
      isolated: false,
      args: [],
      env: {},
      pid: 1,
      electronRelaunch: () => seen.push("electron"),
    });
    expect(choice).toBe("electron");
    expect(seen).toEqual(["electron"]);
  });

  it("starts nothing from an isolated run", () => {
    const seen: string[] = [];
    const choice = relaunchInstalledCopy({
      platform: "linux",
      isolated: true,
      execPath: "/tmp/app.AppImage",
      args: [],
      env: {},
      pid: 1,
      electronRelaunch: () => seen.push("electron"),
    });
    expect(choice).toBe("held");
    expect(seen).toEqual([]);
  });
});
