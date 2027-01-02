import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BuildFlavor } from "@shared/userDataFolders";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { writeRetiredMarker } from "../folderMove/record";
import { PACKAGE_CHANNEL_FILE, PACKAGE_TYPE_FILE } from "./archPackage";
import { CONNECT, farFolderArgs, LOOK, REMOVE } from "./farSystems";
import { UBUNTU_PACKAGE_BIN } from "./ubuntuPackage";

/**
 * The shell a home sends over SSH to find a computer's work (docs/devices.md,
 * "Adding a computer by its address"; docs/helper.md, "Under the other
 * name"), run by this system's own `/bin/sh` in a throwaway home folder laid
 * out as that system keeps its data. A computer's work may be in Infinitary's
 * folder or in Firstmate 3000's: the look reads the grant of the first that
 * holds one, newest first, and the removal and the controller start the copy
 * kept in the first that keeps one, never in a folder that moved.
 */

// Integration budget (docs/test-cohorts.md): /bin/sh and the system's own
// tools the look asks (on Linux its library and installer probes too), four
// looks at most per test.
vi.setConfig({ testTimeout: 30_000 });

const LINUX = process.platform === "linux";

function home() {
  const dir = scratchDir("infinitary-far-home-");
  const appData = LINUX ? join(dir, ".config") : join(dir, "Library", "Application Support");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: dir,
    ...(LINUX ? { XDG_CONFIG_HOME: appData } : {}),
  };
  return { appData, env };
}

function joinedIn(appData: string, folder: string, homeKey: string, deviceId: string): void {
  const work = join(appData, folder, "work");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "home.json"), `${JSON.stringify({ grant: { homeKey, deviceId } })}\n`);
}

function keptIn(appData: string, folder: string): string {
  const app = join(appData, folder, "work", "app");
  const program = LINUX
    ? join(app, "firstmate-3000.AppImage")
    : join(app, "Firstmate 3000.app", "Contents", "MacOS", "Firstmate 3000");
  mkdirSync(join(program, ".."), { recursive: true });
  writeFileSync(program, '#!/bin/sh\nprintf "ran: %s %s\\n" "$0" "$*"\n', { mode: 0o755 });
  return program;
}

function run(
  script: string,
  words: readonly string[],
  env: NodeJS.ProcessEnv,
  flavor: BuildFlavor = "release",
) {
  const ran = spawnSync(
    "/bin/sh",
    ["-c", script, "firstmate", ...farFolderArgs(flavor), ...words],
    {
      env,
      encoding: "utf8",
    },
  );
  return { code: ran.status, stdout: ran.stdout };
}

function look(env: NodeJS.ProcessEnv, flavor: BuildFlavor = "release"): Record<string, string> {
  const { stdout } = run(LOOK, [""], env, flavor);
  return Object.fromEntries(
    stdout
      .split("\n")
      .map((line) => /^infinitary:([a-z0-9]+)=(.*)$/.exec(line.trim()))
      .flatMap((match) => (match ? [[match[1], match[2]]] : [])),
  );
}

describe("the look a home sends to a computer", () => {
  it("reads the grant in Firstmate 3000's folder, then in Infinitary's, and never in one that moved", () => {
    const { appData, env } = home();
    expect(look(env)).toMatchObject({ joined: "no" });

    joinedIn(appData, "firstmate-3000", "older-home", "device-1");
    expect(look(env)).toMatchObject({ joined: "yes", home: "older-home", device: "device-1" });

    // Moved: Infinitary's folder holds the work, and the older one only its recovery copy.
    joinedIn(appData, "infinitary", "older-home", "device-2");
    writeRetiredMarker(join(appData, "firstmate-3000"), join(appData, "infinitary"), "x");
    expect(look(env)).toMatchObject({ joined: "yes", home: "older-home", device: "device-2" });

    // A recovery copy's grant is never read as this computer's.
    const moved = home();
    joinedIn(moved.appData, "firstmate-3000", "older-home", "device-1");
    writeRetiredMarker(
      join(moved.appData, "firstmate-3000"),
      join(moved.appData, "infinitary"),
      "x",
    );
    expect(look(moved.env)).toMatchObject({ joined: "no" });
  });

  it("reads a development stand-in's work folder under either of its names, Infinitary's first", () => {
    const { appData, env } = home();
    joinedIn(appData, "older", "older-home", "device-1");
    joinedIn(appData, "newer", "newer-home", "device-2");
    const older = join(appData, "older", "work");
    const newer = join(appData, "newer", "work");
    expect(look({ ...env, FM3000_HELPER_DATA_DIR: older }, "dev")).toMatchObject({
      joined: "yes",
      device: "device-1",
    });
    expect(look({ ...env, INFINITARY_HELPER_DATA_DIR: newer }, "dev")).toMatchObject({
      joined: "yes",
      device: "device-2",
    });
    expect(
      look({ ...env, FM3000_HELPER_DATA_DIR: older, INFINITARY_HELPER_DATA_DIR: newer }, "dev"),
    ).toMatchObject({ joined: "yes", device: "device-2" });
  });
});

// INF-4835's plan, piece 3: adding by its address a Mac whose window already joined finishes that
// same entry, so the look names the window's grant when its work keeps none.
describe("the look at a Mac whose window joined", () => {
  /** The grant its window keeps beside data folder `folder`'s work, as `JoinedHome` writes it. */
  function windowIn(appData: string, folder: string, grant: Record<string, string>): void {
    const joined = join(appData, folder, "joined");
    mkdirSync(joined, { recursive: true });
    writeFileSync(
      join(joined, "home.json"),
      `${JSON.stringify({ version: 1, grant, name: null, joinedAt: 0 }, null, 2)}\n`,
    );
  }

  it("names a Mac window's home and id while its work keeps no grant, and never one that only controls", () => {
    const { appData, env } = home();
    windowIn(appData, "infinitary", { homeKey: "the-home", deviceId: "air", kind: "mac" });
    expect(look(env)).toMatchObject({ joined: "no", windowhome: "the-home", windowdevice: "air" });

    const view = home();
    windowIn(view.appData, "infinitary", { homeKey: "the-home", deviceId: "air", kind: "view" });
    expect(look(view.env)).not.toHaveProperty("windowhome");

    // Its work's own grant is what the look reads once it keeps one.
    joinedIn(appData, "infinitary", "the-home", "mini");
    const read = look(env);
    expect(read).toMatchObject({ joined: "yes", device: "mini" });
    expect(read).not.toHaveProperty("windowdevice");
  });
});

describe("the removal and the controller a home starts on a computer", () => {
  const words = ["home-pin", "device-1"];

  it("start the copy kept in whichever folder keeps one, newest first, but one that moved", () => {
    const { appData, env } = home();
    const older = keptIn(appData, "firstmate-3000");
    expect(run(REMOVE, words, env)).toEqual({
      code: 0,
      stdout: `ran: ${older} work remove --from-home --home home-pin --device device-1\n`,
    });
    expect(run(CONNECT, words, env).stdout).toBe(
      `ran: ${older} work connect --from-home --home home-pin --device device-1\n`,
    );

    // Infinitary's folder keeps the copy after the move; the older one keeps its own, retired.
    const own = keptIn(appData, "infinitary");
    writeRetiredMarker(join(appData, "firstmate-3000"), join(appData, "infinitary"), "x");
    expect(run(REMOVE, words, env).stdout).toBe(
      `ran: ${own} work remove --from-home --home home-pin --device device-1\n`,
    );
  });

  it("say nothing of this home is there when no folder keeps a copy", () => {
    const { appData, env } = home();
    keptIn(appData, "firstmate-3000");
    writeRetiredMarker(join(appData, "firstmate-3000"), join(appData, "infinitary"), "x");
    expect(run(REMOVE, words, env)).toEqual({
      code: 1,
      stdout: '{"firstmate":"refused","reason":"not-joined"}\n',
    });
  });
});

// Issue #2492: an Arch-based computer with Infinitary's own package runs its
// work from it, while Ubuntu and work that keeps an AppImage stay as they were.
describe.runIf(LINUX)("the program a home starts where a package is installed", () => {
  const words = ["home-pin", "device-1"];

  /** A joined computer with the package of `kind` installed at 0.13.0, whose os-release says `system`. */
  function packaged(kind: string, system: string) {
    const { appData, env } = home();
    const at = scratchDir("infinitary-far-package-");
    const put = (name: string, text: string, mode = 0o644) => {
      writeFileSync(join(at, name), text, { mode });
      return join(at, name);
    };
    const program = put("program", '#!/bin/sh\nprintf "ran: package %s\\n" "$*"\n', 0o755);
    const files: Record<string, string> = {
      "/etc/os-release": put("os-release", system),
      [UBUNTU_PACKAGE_BIN]: program,
      [PACKAGE_TYPE_FILE]: put("package-type", `${kind}\n`),
      [PACKAGE_CHANNEL_FILE]: put("channel", '{"schemaVersion":1,"version":"0.13.0"}\n'),
    };
    const there = (script: string) =>
      Object.entries(files).reduce((text, [from, to]) => text.split(from).join(to), script);
    return {
      appData,
      ran: (script: string) => run(there(script), words, env).stdout,
      says: () => run(there(LOOK), [""], env).stdout,
    };
  }

  const FROM_PACKAGE = "ran: package work connect --from-home --home home-pin --device device-1\n";
  const NOT_JOINED = '{"firstmate":"refused","reason":"not-joined"}\n';
  const OMARCHY = "ID=omarchy\nID_LIKE=arch\n";

  it("is the Arch package's for work that records no AppImage, and the AppImage for work that does", () => {
    const { appData, ran, says } = packaged("arch", OMARCHY);
    expect(says()).toContain("infinitary:archpkg=0.13.0\n");
    // Nothing joined there yet, so nothing is started.
    expect(ran(CONNECT)).toBe(NOT_JOINED);

    joinedIn(appData, "infinitary", "home-pin", "device-1");
    expect(ran(CONNECT)).toBe(FROM_PACKAGE);
    expect(ran(REMOVE)).toBe(FROM_PACKAGE.replace("connect", "remove"));

    // A file an earlier setup left is not what the work runs from, until its record names it.
    const appImage = keptIn(appData, "infinitary");
    expect(ran(CONNECT)).toBe(FROM_PACKAGE);
    writeFileSync(
      join(appData, "infinitary", "work", "installed.json"),
      `${JSON.stringify({ app: appImage, service: null }, null, 2)}\n`,
    );
    expect(ran(CONNECT)).toBe(FROM_PACKAGE.replace("package", appImage));
  });

  it("stays the Ubuntu package's on Ubuntu, and the AppImage on a system with another package", () => {
    const ubuntu = packaged("deb", 'ID=ubuntu\nVERSION_ID="24.04"\n');
    joinedIn(ubuntu.appData, "infinitary", "home-pin", "device-1");
    expect(ubuntu.says()).not.toContain("archpkg");
    expect(ubuntu.ran(CONNECT)).toBe(FROM_PACKAGE);

    const fedora = packaged("rpm", "ID=fedora\nVERSION_ID=43\n");
    joinedIn(fedora.appData, "infinitary", "home-pin", "device-1");
    expect(fedora.says()).not.toContain("archpkg");
    expect(fedora.ran(CONNECT)).toBe(NOT_JOINED);
    const appImage = keptIn(fedora.appData, "infinitary");
    expect(fedora.ran(CONNECT)).toBe(FROM_PACKAGE.replace("package", appImage));
  });
});
