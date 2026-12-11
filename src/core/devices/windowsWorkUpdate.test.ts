import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { remoteLoginWords } from "@shared/remoteLogin";
import { WINDOWS_WORK_UPDATE_CHANGE } from "@shared/workUpdate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOME_APP, stops, world } from "../../../tests/helpers/computerUpdateWorld";
import { changesWithout } from "../connection/contractChanges";
import { WORK_INSTALLER_FOLDER } from "../helper/windowsWorkUpdate";

/**
 * A Windows PC that runs work, updated by its home (docs/devices.md,
 * "Updating a Windows PC"; `windows-work-update`, part of the plan that
 * every copy whose install asks no password follows the first mate's
 * version): the home names its version's Windows installer, the PC's own
 * run downloads and checks it and hands it over once it let go. The real
 * pairing, connection, list and run; the download site and the hand-over,
 * which only Windows runs (`windowsHandOverScript`, checked on Windows by
 * windows.yml's update check), are the test's.
 */

vi.setConfig({ testTimeout: 10_000 });

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

const WINDOWS = { system: "windows", chip: "x64" } as const;
const INSTALLER = `https://github.com/kunchenguid/infinitary/releases/download/v${HOME_APP}/Infinitary-${HOME_APP}-windows-x64-setup.exe`;

/** An installer as the download site serves it: its bytes, and what each request got. */
function downloadSite(bytes: Buffer) {
  const asked: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    asked.push(String(input));
    return new Response(new Uint8Array(bytes), {
      headers: { "content-length": String(bytes.length) },
    });
  };
  return { asked, fetchImpl };
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe("a Windows PC that runs work on an older version", () => {
  it("downloads this computer's installer itself, checks it and hands it to Task Scheduler's entry once its run let go", async () => {
    const bytes = Buffer.from("MZ the installer for the home's version");
    const site = downloadSite(bytes);
    const at = await world({
      fromAnotherMac: true,
      download: { url: INSTALLER, sha256: sha256(bytes) },
    });
    const handedOver: string[] = [];
    const before = at.start({
      appVersion: "0.1.20",
      system: WINDOWS,
      windowsUpdate: {
        executable: "C:\\Users\\ada\\AppData\\Local\\Programs\\Infinitary\\Infinitary.exe",
        fetchImpl: site.fetchImpl,
        handOver: async (script) => {
          handedOver.push(script);
        },
      },
    });
    await expect
      .poll(() => at.view()?.otherVersion)
      .toMatchObject({ updateBy: "connection", downloads: true });
    expect(at.view()?.system).toBe("windows");

    const updating = at.computers.update(at.deviceId);
    expect(await before.ended).toBe("updated");
    expect(site.asked).toEqual([INSTALLER]);
    // Handed over once, for the installer it checked and the run's own entry.
    expect(handedOver).toHaveLength(1);
    const installer = join(
      at.dataDir,
      WORK_INSTALLER_FOLDER,
      `Infinitary-${HOME_APP}-windows-x64-setup.exe`,
    );
    expect(readFileSync(installer)).toEqual(bytes);
    expect(handedOver[0]).toContain(installer);
    expect(handedOver[0]).toContain("$task = 'com.kunchenguid.firstmate3000.dev.work'");
    // The hand-over and Task Scheduler start the new version, which comes back.
    at.start({ appVersion: HOME_APP, system: WINDOWS });
    await updating;
    expect(at.feed().filter((line) => !/\d+(\.\d+)? ?[KMG]?B/.test(line))).toEqual([
      remoteLoginWords.updating({ name: "Mac mini", user: "builder", onThisMac: false }),
      remoteLoginWords.starting("Mac mini"),
      remoteLoginWords.updated({ name: "Mac mini", user: "builder", onThisMac: false }, "running"),
    ]);
    // Never this computer's own copy: it has none for Windows.
    expect(at.said.some((event) => event.copy?.state === "sending")).toBe(false);
  });

  it("refuses, with nothing changed there, when the installer it downloaded does not match its published checksum", async () => {
    const site = downloadSite(Buffer.from("MZ another file"));
    const at = await world({
      fromAnotherMac: true,
      download: { url: INSTALLER, sha256: sha256(Buffer.from("MZ the published installer")) },
    });
    let handedOver = false;
    const running = at.start({
      appVersion: "0.1.20",
      system: WINDOWS,
      windowsUpdate: {
        executable: "C:\\Infinitary\\Infinitary.exe",
        fetchImpl: site.fetchImpl,
        handOver: async () => {
          handedOver = true;
        },
      },
    });
    await expect.poll(() => at.view()?.otherVersion?.downloads).toBe(true);
    await expect(at.computers.update(at.deviceId)).rejects.toThrow(
      m.devicesWindowsDownloadMismatch({ device: "Mac mini", version: HOME_APP }),
    );
    expect(at.feed().at(-1)).toBe(
      m.devicesWindowsInstallThere({ device: "Mac mini", version: HOME_APP }),
    );
    expect(handedOver).toBe(false);
    expect(existsSync(join(at.dataDir, WORK_INSTALLER_FOLDER))).toBe(false);
    expect(running.state().contact).toBe("in-reach");
  });

  it("refuses before its crew is paused when this version published no Windows installer", async () => {
    const at = await world({ fromAnotherMac: true, download: () => Promise.resolve(null) });
    at.start({ appVersion: "0.1.20", system: WINDOWS });
    await expect.poll(() => at.view()?.otherVersion?.downloads).toBe(true);
    await expect(at.computers.update(at.deviceId)).rejects.toThrow(
      m.devicesWindowsNoInstaller({ version: HOME_APP }),
    );
    expect(at.crew).toEqual([]);
  });

  it("refuses as unreachable, before its crew is paused, when the release downloads cannot be looked up", async () => {
    const at = await world({
      fromAnotherMac: true,
      download: () => Promise.reject(new Error("The release downloads could not be reached.")),
    });
    at.start({ appVersion: "0.1.20", system: WINDOWS });
    await expect.poll(() => at.view()?.otherVersion?.downloads).toBe(true);
    await expect(at.computers.update(at.deviceId)).rejects.toThrow(
      m.devicesWindowsInstallerUnreachable({ version: HOME_APP }),
    );
    expect(at.crew).toEqual([]);
  });

  it("refuses a second update asked while the installer is still looked up", async () => {
    let found: (download: { url: string; sha256: string } | null) => void = () => {};
    const lookups: number[] = [];
    const at = await world({
      fromAnotherMac: true,
      download: () => {
        lookups.push(lookups.length);
        return new Promise((resolve) => {
          found = resolve;
        });
      },
    });
    at.start({ appVersion: "0.1.20", system: WINDOWS });
    await expect.poll(() => at.view()?.otherVersion?.downloads).toBe(true);
    const first = at.computers.update(at.deviceId);
    await expect.poll(() => lookups.length).toBe(1);
    await expect(at.computers.update(at.deviceId)).rejects.toThrow(
      "Mac mini is being updated already.",
    );
    expect(lookups).toHaveLength(1);
    found(null);
    await expect(first).rejects.toThrow(m.devicesWindowsNoInstaller({ version: HOME_APP }));
  });

  it("from before the change, is not offered an update: a newer Infinitary is installed there", async () => {
    const at = await world({
      fromAnotherMac: true,
      download: { url: INSTALLER, sha256: "0".repeat(64) },
    });
    at.start({
      appVersion: "0.1.20",
      system: WINDOWS,
      changes: changesWithout(WINDOWS_WORK_UPDATE_CHANGE),
    });
    await expect.poll(() => at.view()?.otherVersion).toBeDefined();
    expect(at.view()?.otherVersion?.downloads).toBeUndefined();
    await expect(at.computers.update(at.deviceId)).rejects.toThrow(
      "Install the newer Infinitary on Mac mini",
    );
    expect(at.crew).toEqual([]);
  });
});
