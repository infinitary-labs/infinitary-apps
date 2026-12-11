import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { policyOf } from "@shared/managedPolicy";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type ChannelPolicy, channelPolicyOf } from "./channelLock";
import type { MacUpdateDriver } from "./macUpdates";
import { buildUpdateTarget, INFINITARY_TAP, targetsUrlOf } from "./updateChannels";
import { createInstalledUpdateChecker, runCaskUpgrade } from "./updateChecker";

// INF-12006's approved plan, part B: a Homebrew copy open on another
// computer follows the first mate's version by running its cask's upgrade
// once the cask offers that version or newer (docs/view.md, "Following the
// home's version"). The upgrade runs a shell with a stand-in brew and open.

// Integration budget (docs/test-cohorts.md): the slowest case, which waits
// out two shells' one-second reopen waits, measured 2.3 s; five times that.
vi.setConfig({ testTimeout: 15_000 });

const HOME_VERSION = "0.8.19-alpha.3";

/**
 * A scratch `brew` that records each call, fails `upgrade` when asked to,
 * and, as the cask's `uninstall quit:` does, ends the app it upgrades
 * (`quits`); and a scratch `open` that records what it opened.
 */
function standInBrew(how: { upgradeFails?: boolean; quits?: number } = {}) {
  const dir = scratchDir("inf-brew-stand-in-");
  const calls = join(dir, "calls.txt");
  const opened = join(dir, "opened.txt");
  const brew = join(dir, "brew");
  writeFileSync(
    brew,
    [
      "#!/bin/sh",
      `echo "$*" >> '${calls}'`,
      ...(how.quits ? [`[ "$1" = upgrade ] && kill ${how.quits}`] : []),
      ...(how.upgradeFails ? ['[ "$1" = upgrade ] && exit 1'] : []),
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(brew, 0o755);
  const open = join(dir, "open");
  writeFileSync(open, `#!/bin/sh\necho "$*" >> '${opened}'\n`);
  chmodSync(open, 0o755);
  const env = { PATH: `${dir}:/bin:/usr/bin` };
  const lines = (file: string) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => line.length > 0)
      : [];
  return { env, recorded: () => lines(calls), opened: () => lines(opened) };
}

function homebrewCopy(
  caskVersion: string,
  brew: ReturnType<typeof standInBrew>,
  policy?: ChannelPolicy,
) {
  const driver: MacUpdateDriver = {
    installation: { kind: "homebrew", channel: "alpha", tap: INFINITARY_TAP },
    check: async () => null,
    download: async () => {},
    install: async () => {},
  };
  const target = buildUpdateTarget({
    version: caskVersion,
    assetName: `Infinitary-${caskVersion}-universal.zip`,
    sha256: "a".repeat(64),
    sourceCommit: "c".repeat(40),
  });
  // Under a policy the stable cask offers a version the home could follow,
  // so only the channel tells a copy locked to it apart.
  const stableTarget = buildUpdateTarget({
    version: "0.8.19",
    assetName: "Infinitary-0.8.19-universal.zip",
    sha256: "b".repeat(64),
    sourceCommit: "d".repeat(40),
  });
  const relaunch = vi.fn();
  const updates = createInstalledUpdateChecker({
    app: { version: "0.8.18", packaged: true, userDataDir: scratchDir("inf-brew-data-") },
    openExternal: () => {},
    env: {},
    macDriver: driver,
    fetchImpl: (async (input: string | URL | Request) =>
      String(input) === targetsUrlOf(INFINITARY_TAP)
        ? Response.json({
            schemaVersion: 1,
            targets: { alpha: target, ...(policy ? { stable: stableTarget } : {}) },
          })
        : new Response("not here", { status: 404 })) as typeof fetch,
    relaunch,
    runCask: (command, options) => runCaskUpgrade(command, { ...options, env: brew.env }),
    ...(policy ? { policy } : {}),
  });
  return { updates, relaunch };
}

describe("a Homebrew copy open on another computer follows the home's version", () => {
  it("runs its own cask's upgrade once the cask offers the home's version, then starts again", async () => {
    const brew = standInBrew();
    const f = homebrewCopy(HOME_VERSION, brew);
    expect(await f.updates.follow?.(HOME_VERSION)).toEqual({ ok: true });
    expect(await f.updates.installFollowed?.(HOME_VERSION, () => true)).toEqual({ ok: true });
    expect(brew.recorded()).toEqual([
      "update",
      "upgrade --cask infinitary-labs/tap/infinitary@alpha",
    ]);
    expect(f.relaunch).toHaveBeenCalledTimes(1);
  });

  it("follows a home on an older version than the cask offers, which the upgrade passes", async () => {
    const brew = standInBrew();
    const f = homebrewCopy("0.8.19-alpha.5", brew);
    expect(await f.updates.follow?.(HOME_VERSION)).toEqual({ ok: true });
  });

  it("answers cannot while the cask offers an older version than the home's", async () => {
    const brew = standInBrew();
    const f = homebrewCopy("0.8.19-alpha.1", brew);
    expect(await f.updates.follow?.(HOME_VERSION)).toEqual({
      ok: false,
      reason: "package-manager",
    });
    expect(f.relaunch).not.toHaveBeenCalled();
  });

  it("keeps running and names the command when the upgrade fails", async () => {
    const brew = standInBrew({ upgradeFails: true });
    const f = homebrewCopy(HOME_VERSION, brew);
    await f.updates.follow?.(HOME_VERSION);
    const result = await f.updates.installFollowed?.(HOME_VERSION, () => true);
    expect(result).toMatchObject({ ok: false });
    expect(result && "problem" in result ? result.problem : "").toContain(
      "brew update && brew upgrade --cask infinitary-labs/tap/infinitary@alpha",
    );
    expect(f.relaunch).not.toHaveBeenCalled();
  });

  it("answers cannot under a policy that locks another channel than its cask's, and runs no brew", async () => {
    const brew = standInBrew();
    const policy = policyOf([
      {
        kind: "file",
        location: "/etc/infinitary/managed-policy.json",
        state: "read",
        values: { updateChannel: "stable" },
        unknownKeys: [],
        unknownValues: [],
      },
    ]);
    const f = homebrewCopy(
      "0.8.20-alpha.1",
      brew,
      channelPolicyOf({ current: () => policy, subscribe: () => () => {} }),
    );
    expect(await f.updates.follow?.("0.8.19")).toEqual({ ok: false, reason: "package-manager" });
    expect(brew.recorded()).toEqual([]);
  });
});

// The Careful review of the Homebrew follow: the cask quits the app while it
// replaces it, so the upgrade runs apart from the app and opens it again.
describe("a cask upgrade that quits the app", () => {
  const app = "/Applications/Infinitary.app";
  const running = () => {
    const child = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
    const ended = new Promise<void>((done) => child.once("exit", () => done()));
    return { pid: child.pid ?? 0, ended, stop: () => child.kill() };
  };

  it("goes on after the app ended and opens it again once brew finished", async () => {
    const copy = running();
    const brew = standInBrew({ quits: copy.pid });
    const upgrade = runCaskUpgrade(
      "brew update && brew upgrade --cask infinitary-labs/tap/infinitary",
      {
        env: brew.env,
        reopen: { pid: copy.pid, app, waitSeconds: 10 },
      },
    );
    await copy.ended;
    await upgrade;
    await vi.waitFor(() => expect(brew.opened()).toEqual([app]), { timeout: 10_000 });
    expect(brew.recorded()).toEqual(["update", "upgrade --cask infinitary-labs/tap/infinitary"]);
  });

  it("opens nothing while the app it upgraded still runs, and nothing after a failed upgrade", async () => {
    const copy = running();
    try {
      const brew = standInBrew();
      await runCaskUpgrade("brew upgrade --cask infinitary-labs/tap/infinitary", {
        env: brew.env,
        reopen: { pid: copy.pid, app, waitSeconds: 1 },
      });
      const failing = standInBrew({ upgradeFails: true });
      await expect(
        runCaskUpgrade("brew upgrade --cask infinitary-labs/tap/infinitary", {
          env: failing.env,
          reopen: { pid: process.pid + 1_000_000, app, waitSeconds: 1 },
        }),
      ).rejects.toThrow("Homebrew could not upgrade Infinitary");
      // Past each shell's one-second reopen wait.
      await new Promise((done) => setTimeout(done, 2_000));
      expect(brew.opened()).toEqual([]);
      expect(failing.opened()).toEqual([]);
    } finally {
      copy.stop();
    }
  });
});
