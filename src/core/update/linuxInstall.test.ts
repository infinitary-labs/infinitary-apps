import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  createLinuxInstaller,
  type LinuxInstallPlan,
  runsWithoutNewPrivileges,
} from "./linuxInstall";

// INF-2245 (INF-2223's approved stop-and-resume update): an in-app Linux
// update saves the crew's work once its download is checked and before it
// replaces anything; when that save does not finish, nothing is replaced.

const NEW_BUILD = "the new build's bytes";

function installer(spawnImpl = vi.fn(), noNewPrivileges = false) {
  const root = scratchDir("inf-linux-install-");
  const dataRoot = join(root, "data");
  const appFolder = join(root, "apps");
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(appFolder, { recursive: true });
  const target = join(appFolder, "Infinitary.AppImage");
  writeFileSync(target, "the old build's bytes");
  const relaunch = vi.fn();
  const fetchImpl = vi.fn(async () => new Response(NEW_BUILD));
  const install = createLinuxInstaller({
    dataRoot,
    fetchImpl,
    env: () => ({}),
    relaunch,
    spawnImpl: spawnImpl as never,
    noNewPrivileges: () => noNewPrivileges,
  });
  const plan = (kind: LinuxInstallPlan["package"]): LinuxInstallPlan => ({
    package: kind,
    version: "0.6.3",
    channel: "stable",
    download: {
      url: `https://example.invalid/Infinitary-0.6.3.${kind}`,
      sha256: createHash("sha256").update(NEW_BUILD).digest("hex"),
    },
    ...(kind === "appimage" ? { appImage: target } : {}),
  });
  return { install, plan, target, appFolder, dataRoot, relaunch, spawnImpl, fetchImpl };
}

describe("the in-app Linux update saves the crew's work before replacing the copy", () => {
  it("replaces the AppImage only after the save, then starts the new build", async () => {
    const f = installer();
    const beforeReplace = vi.fn(async () => {
      // The download is checked and waits beside the old build, untouched.
      expect(readFileSync(f.target, "utf8")).toBe("the old build's bytes");
      expect(readdirSync(f.appFolder)).toHaveLength(2);
    });
    await f.install(f.plan("appimage"), beforeReplace);
    expect(beforeReplace).toHaveBeenCalledTimes(1);
    expect(readFileSync(f.target, "utf8")).toBe(NEW_BUILD);
    expect(f.relaunch).toHaveBeenCalledWith(f.target);
  });

  it("leaves the AppImage and starts nothing when the save does not finish", async () => {
    const f = installer();
    await expect(
      f.install(f.plan("appimage"), async () => {
        throw new Error("Update later");
      }),
    ).rejects.toThrow("Update later");
    expect(readFileSync(f.target, "utf8")).toBe("the old build's bytes");
    expect(readdirSync(f.appFolder)).toEqual(["Infinitary.AppImage"]);
    expect(f.relaunch).not.toHaveBeenCalled();
  });

  it("never asks for the system password for a package when the save does not finish", async () => {
    const f = installer();
    await expect(
      f.install(f.plan("deb"), async () => {
        throw new Error("Update later");
      }),
    ).rejects.toThrow("Update later");
    expect(f.spawnImpl).not.toHaveBeenCalled();
    expect(existsSync(join(f.dataRoot, "updates"))).toBe(false);
    expect(f.relaunch).not.toHaveBeenCalled();
  });
});

// The Linux update that said "This computer could not ask for your password":
// a copy started with no-new-privileges, as Electron's relaunch started it,
// cannot run pkexec, which then exits 127 at once with no prompt.
describe("a deb or rpm update in a copy that cannot ask for the password", () => {
  // Real readings of /proc/self/status around the flag: a process the desktop's
  // service manager started, and one Electron's relaunch started.
  const STATUS = (flag: 0 | 1) =>
    [
      "CapBnd:\t000001ffffffffff",
      "CapAmb:\t0000000000000000",
      `NoNewPrivs:\t${flag}`,
      "Seccomp:\t0",
      "Seccomp_filters:\t0",
      "Speculation_Store_Bypass:\tthread vulnerable",
    ].join("\n");

  it("reads the flag from the process status", () => {
    const root = scratchDir("inf-linux-status-");
    writeFileSync(join(root, "set"), STATUS(1));
    writeFileSync(join(root, "clear"), STATUS(0));
    expect(runsWithoutNewPrivileges(join(root, "set"))).toBe(true);
    expect(runsWithoutNewPrivileges(join(root, "clear"))).toBe(false);
    expect(runsWithoutNewPrivileges(join(root, "missing"))).toBe(false);
  });

  it("says to reopen the app, and downloads, saves and asks nothing", async () => {
    for (const kind of ["deb", "rpm"] as const) {
      const f = installer(vi.fn(), true);
      const beforeReplace = vi.fn(async () => {});
      await expect(f.install(f.plan(kind), beforeReplace)).rejects.toThrow(
        m.updateLinuxReopenToInstall(),
      );
      expect(f.fetchImpl).not.toHaveBeenCalled();
      expect(beforeReplace).not.toHaveBeenCalled();
      expect(f.spawnImpl).not.toHaveBeenCalled();
      expect(f.relaunch).not.toHaveBeenCalled();
    }
  });

  it("still replaces an AppImage, which asks for no password", async () => {
    const f = installer(vi.fn(), true);
    await f.install(f.plan("appimage"));
    expect(readFileSync(f.target, "utf8")).toBe(NEW_BUILD);
    expect(f.relaunch).toHaveBeenCalledWith(f.target);
  });
});
