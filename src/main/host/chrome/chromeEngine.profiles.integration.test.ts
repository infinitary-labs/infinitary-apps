import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { chromiumTempEnv } from "../../../../tests/helpers/browserChromiumTemp";
import {
  chrome,
  engine,
  engines,
  local,
  NO_CLIPBOARD,
  opening,
  press,
  serveChromeEngineSite,
  textOf,
  until,
} from "../../../../tests/helpers/chromeEngineSite";
import { writeNodeStandIn } from "../../../../tests/helpers/nodeStandIn";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { type ChromeEngine, ChromeUnavailable, createChromeEngine } from "./chromeEngine";
import type { InstalledBrowserPolicy } from "./chromePolicy";
import { createEngineCopy } from "./engineCopy";

/**
 * How the task browser's Chrome starts, why one is declined, and what its
 * profiles leave on disk, driven for real as chromeEngine.integration.test.ts
 * drives the engine, and a probe as it is.
 */

// Each case starts its own Chrome (docs/test-cohorts.md budget).
vi.setConfig({ testTimeout: 15_000 });

serveChromeEngineSite();

describe("a computer whose Chrome cannot open the browser", () => {
  it("says Chrome is not installed when the computer has none", async () => {
    const { open } = await opening();
    const dir = scratchDir("chrome-none-");
    const none = createChromeEngine({
      executable: () => undefined,
      platform: process.platform,
      profileDir: join(dir, "profile"),
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    await expect(none.open(open)).rejects.toMatchObject({ reason: "not-installed" });
  });

  /** A stand-in Chrome that answers its pipe as a Chrome of `product` would, or ends at once. */
  function standIn(dir: string, product: string | undefined): string {
    const path = join(dir, "chrome");
    const answer = product
      ? `const out = require("node:fs").createWriteStream(null, { fd: 4 });
require("node:fs").createReadStream(null, { fd: 3 }).on("data", (chunk) => {
  for (const text of chunk.toString().split("\\0").filter(Boolean)) {
    const { id } = JSON.parse(text);
    out.write(JSON.stringify({ id, result: { product: ${JSON.stringify(product)} } }) + "\\0");
  }
});`
      : "process.exit(3);";
    writeNodeStandIn(path, `${answer}\n`);
    return path;
  }

  it.each([
    ["too-old", "Chrome/120.0.6099.71"],
    ["would-not-start", undefined],
  ] as const)("says %s for a Chrome that answers as %s", async (reason, product) => {
    const { open } = await opening();
    const dir = scratchDir("chrome-stand-in-");
    const executable = standIn(dir, product);
    expect(existsSync(executable)).toBe(true);
    const declined = createChromeEngine({
      executable: () => executable,
      platform: process.platform,
      profileDir: join(dir, "profile"),
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    const error = await declined.open(open).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ChromeUnavailable);
    expect(error).toMatchObject({ reason });
  });

  it("stops a Chrome that a failed open was the only use of", async () => {
    const { open } = await opening();
    const dir = scratchDir("chrome-refuses-");
    const executable = join(dir, "chrome");
    const closed = join(dir, "closed");
    // Answers as a current Chrome, refuses to make a browser, and marks Browser.close.
    writeNodeStandIn(
      executable,
      `const fs = require("node:fs");
const out = fs.createWriteStream(null, { fd: 4 });
fs.createReadStream(null, { fd: 3 }).on("data", (chunk) => {
  for (const text of chunk.toString().split("\\0").filter(Boolean)) {
    const { id, method } = JSON.parse(text);
    if (method === "Browser.close") {
      fs.writeFileSync(${JSON.stringify(closed)}, "");
      process.exit(0);
    }
    const answer = method === "Target.createBrowserContext"
      ? { id, error: { code: -32000, message: "no browser here" } }
      : { id, result: method === "Browser.getVersion" ? { product: "Chrome/157.0.0.0" } : {} };
    out.write(JSON.stringify(answer) + "\\0");
  }
});
`,
    );
    const refusing = createChromeEngine({
      executable: () => executable,
      platform: process.platform,
      profileDir: join(dir, "profile"),
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    await expect(refusing.open(open)).rejects.toMatchObject({ reason: "would-not-start" });
    await until(() => existsSync(closed));
  });
});

/**
 * Under the managed key disableBuiltInBrowserEngine each browser is its own
 * Chrome in a fresh profile on disk, removed when it closes, and the
 * browser's own managed policy decides whether it may open at all
 * (docs/task-browser.md, "Installed browser engines"; INF-10824's goal and
 * the captain's profile-per-browser answer).
 */
describe.skipIf(!chrome)("one browser's own Chrome under the managed key", () => {
  /** A fresh-profile engine as the host makes one, with a stand-in for the browser's own policy. */
  function freshEngine(
    policy: InstalledBrowserPolicy = { debugging: true, extensions: [] },
    extensionsMs?: number,
    executable: string | undefined = chrome,
  ): { made: ChromeEngine; profileDir: string; downloadsDir: string; stopped: Promise<void> } {
    const dir = scratchDir("chrome-fresh-");
    const profileDir = join(dir, "profile");
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const made = createChromeEngine({
      kept: true,
      fresh: { stopped: () => stop() },
      policy: async () => policy,
      ...(extensionsMs === undefined ? {} : { extensionsMs }),
      executable: () => executable,
      platform: process.platform,
      profileDir,
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(made);
    return { made, profileDir, downloadsDir: join(dir, "downloads"), stopped };
  }

  it("opens in a fresh profile of its own and removes it once the browser closes", async () => {
    const { open } = await opening();
    const { made, profileDir, stopped } = freshEngine();
    const page = await made.open({ ...open, installedOnly: true });
    expect(page.engine?.kind).toBe("chrome");
    await page.load(local("/"));
    expect(await textOf(page, "Sign up")).toBeDefined();
    expect(existsSync(join(profileDir, "Default"))).toBe(true);
    page.close();
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
  });

  // It shows the file arrives under the key, never which of Chrome's download
  // paths carried it: the hosted DownloadRestrictions case proves that.
  it("saves a download where the core says under the managed key", async () => {
    const downloads = scratchDir("chrome-downloads-");
    const { open, recorded } = await opening({ downloads });
    const { made } = freshEngine();
    const page = await made.open({ ...open, installedOnly: true });
    await page.load(local("/download"));
    await press(page, "Get", "link");
    const outcome = await until(() => recorded.downloads[0]);
    expect(outcome.state).toBe("completed");
    expect(readFileSync(join(downloads, "receipt.txt"), "utf8")).toBe("a receipt");
    page.close();
  });

  it("refuses before Chrome starts when the browser's own policy turns remote debugging off", async () => {
    const { open } = await opening();
    const { made, profileDir } = freshEngine({ debugging: false, extensions: [] });
    await expect(made.open({ ...open, installedOnly: true })).rejects.toMatchObject({
      reason: "debugging-off",
    });
    expect(existsSync(profileDir)).toBe(false);
  });

  it("refuses naming a force-installed extension that never starts, and removes the profile", async () => {
    const missing = "abcdefghijklmnopabcdefghijklmnop";
    const { open } = await opening();
    const { made, profileDir, stopped } = freshEngine(
      { debugging: true, extensions: [missing] },
      1_000,
    );
    await expect(made.open({ ...open, installedOnly: true })).rejects.toMatchObject({
      reason: "extension-missing",
      extension: missing,
    });
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
  });

  // INF-10824's review, F4: a Chrome that fails at its start never reaches
  // its stop, yet docs/task-browser.md says its folder goes once it exits.
  it("removes the profile and tells its owner when Chrome ends at its start", async () => {
    const dir = scratchDir("chrome-ends-at-start-");
    const ends = join(dir, "ends-at-start");
    writeFileSync(ends, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const { open } = await opening();
    const { made, profileDir, downloadsDir, stopped } = freshEngine(undefined, undefined, ends);
    await expect(made.open({ ...open, installedOnly: true })).rejects.toMatchObject({
      reason: "would-not-start",
    });
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
    expect(existsSync(downloadsDir)).toBe(false);
  });

  // INF-10824's review, F3: the kept profile's Chrome outlives a missed
  // extension wait, so the next open waits again instead of refusing at once.
  it("waits again in the kept profile once an extension that missed its wait installs", async () => {
    const missing = "abcdefghijklmnopabcdefghijklmnop";
    const dir = scratchDir("chrome-kept-wait-");
    const profileDir = join(dir, "profile");
    const made = createChromeEngine({
      kept: true,
      policy: async () => ({ debugging: true, extensions: [missing] }),
      extensionsMs: 1_000,
      executable: () => chrome,
      platform: process.platform,
      profileDir,
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(made);
    const { open } = await opening();
    await expect(made.open({ ...open, kept: true, installedOnly: true })).rejects.toMatchObject({
      reason: "extension-missing",
    });
    // Where an installed extension with no target of its own is found.
    mkdirSync(join(profileDir, "Default", "Extensions", missing), { recursive: true });
    const page = await made.open({ ...open, kept: true, installedOnly: true });
    expect(page.engine?.kind).toBe("chrome");
    page.close();
  });
});

/**
 * Where Chrome keeps a profile's disk cache (docs/task-browser.md, "Installed
 * browser engines"; INF-16035): inside the profile folder. For a profile under
 * the app data folder, as the app's are on a Mac and on Linux, Chrome would
 * otherwise keep it in the cache folder, which the files command does not
 * refuse and a fresh profile's stop left behind. Each profile sits under a
 * scratch home's app data folder: Chrome takes its home from
 * CFFIXED_USER_HOME on a Mac and its folders from XDG_CONFIG_HOME and
 * XDG_CACHE_HOME on Linux.
 */
describe.skipIf(!chrome)("the disk cache of a profile under the app data folder", () => {
  function underAppData(): { env: () => NodeJS.ProcessEnv; data: string; caches: string } {
    const mac = process.platform === "darwin";
    // Chrome reads a Mac profile by its real path, `/private/var/...` under the
    // temporary folder, and CoreFoundation's home as `/var/...`, so there the
    // two never match and Chrome keeps the cache inside the profile unasked.
    // The data volume's own path for the same folder reads the same to both.
    const home = mac
      ? join("/System/Volumes/Data", realpathSync(scratchDir("chrome-home-")))
      : scratchDir("chrome-home-");
    return {
      env: () => ({
        ...chromiumTempEnv(),
        CFFIXED_USER_HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_CACHE_HOME: join(home, ".cache"),
      }),
      data: join(home, ...(mac ? ["Library", "Application Support"] : [".config"]), "infinitary"),
      caches: join(home, ...(mac ? ["Library", "Caches"] : [".cache"]), "infinitary"),
    };
  }

  /** Every file under a folder, none when it is not there: Chrome leaves empty folders behind. */
  function filesUnder(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  }

  it("keeps the kept profile's cache inside its folder", async () => {
    const { env, data, caches } = underAppData();
    const profileDir = join(data, "task-browser-chrome-kept");
    const kept = createChromeEngine({
      kept: true,
      executable: () => chrome,
      platform: process.platform,
      profileDir,
      downloadsDir: join(data, "downloads"),
      env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(kept);
    const { open } = await opening();
    const page = await kept.open(open);
    await page.load(local("/kept-an-hour"));
    expect(await until(() => textOf(page, "your account"))).toBe("your account");
    page.close();
    // Chrome writes what is left of its cache as it exits.
    await kept.stop();
    expect(filesUnder(join(profileDir, "Default", "Cache", "Cache_Data"))).not.toEqual([]);
    expect(filesUnder(caches)).toEqual([]);
  });

  it("leaves nothing of a fresh profile's cache once its browser closes", async () => {
    const { env, data, caches } = underAppData();
    const profileDir = join(data, "task-browser-profiles", "chrome-1");
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const fresh = createChromeEngine({
      kept: true,
      fresh: { stopped: () => stop() },
      policy: async () => ({ debugging: true, extensions: [] }),
      executable: () => chrome,
      platform: process.platform,
      profileDir,
      downloadsDir: join(data, "downloads"),
      env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(fresh);
    const { open } = await opening();
    const page = await fresh.open({ ...open, installedOnly: true });
    await page.load(local("/kept-an-hour"));
    expect(await until(() => textOf(page, "your account"))).toBe("your account");
    page.close();
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
    expect(existsSync(join(caches, "task-browser-profiles", "chrome-1"))).toBe(false);
    expect(filesUnder(caches)).toEqual([]);
  });
});

describe.skipIf(!chrome)("the app Chrome runs from", () => {
  // The task's intent: on a Mac, another app's open of Google Chrome reaches
  // the person's own Chrome while a task browser runs. macOS decides that by
  // the folder each running copy was started from, which it lists.
  it.runIf(process.platform === "darwin")(
    "runs from a copy of Chrome's app that macOS does not take for the installed one",
    async () => {
      const { open } = await opening();
      const dir = scratchDir("chrome-engine-");
      const folder = join(dir, "app");
      const copy = createEngineCopy({ folder, env: chromiumTempEnv, log: () => undefined });
      // macOS checks a new copy's files at its first run, which the copy
      // does before any browser is given it.
      expect(await copy.executableFor(String(chrome))).toBe(chrome);
      await copy.settled();
      const running = engine(dir, undefined, undefined, undefined, copy.executableFor);
      const page = await running.open(open);
      expect(await page.load(local("/facts"))).toEqual({ ok: true, status: 200 });
      expect(JSON.parse(await until(() => textOf(page, "webdriver"))).brands).toContain(
        "Google Chrome",
      );
      const processes = execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" });
      const browser = processes
        .split("\n")
        .find((line) => line.includes(`--user-data-dir=${join(dir, "profile")}`));
      const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(browser ?? "") ?? [];
      expect(command).toContain(`${folder}/`);
      const listed = execFileSync(
        "/usr/bin/lsappinfo",
        ["info", "-only", "bundlepath", `#${pid}`],
        {
          encoding: "utf8",
        },
      );
      expect(listed).toContain(`${folder}/`);
      expect(listed).not.toContain("Google Chrome.app");
      page.close();
    },
    240_000,
  );

  // A computer may refuse to run an app from outside Applications.
  it("opens with the installed Chrome when its copy does not start", async () => {
    const { open } = await opening();
    const dir = scratchDir("chrome-engine-");
    const copy = join(dir, "copy-that-ends-at-start");
    writeFileSync(copy, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const running = engine(dir, undefined, undefined, undefined, async () => copy);
    const page = await running.open(open);
    expect(await page.load(local("/facts"))).toEqual({ ok: true, status: 200 });
    page.close();
  });
});
