import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { helperPlace } from "../src/core/helper/place";
import { CLAUDE_USAGE_URL } from "../src/core/quota/providers/claude";
import { readStandIns } from "../src/core/standIns";
import { SETTING_PREFIXES } from "../src/shared/envSettings";
import { PHONE_PUSH_RELAY } from "../src/shared/phonePush";
import { builtAppDir, hermeticEnv, launchApp } from "./e2e/launch";
import { scratchDir } from "./helpers/scratchDirs";

const temporaryDirs: string[] = [];

function temporaryCheckout() {
  const dir = scratchDir("infinitary-e2e-launch-");
  temporaryDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("e2e Electron launch guard", () => {
  it("refuses an unbuilt worktree before Electron can show its missing-app dialog", () => {
    const worktree = temporaryCheckout();

    expect(() => builtAppDir(worktree)).toThrow(/E2E requires a built Electron app/);
    expect(() => builtAppDir(worktree)).toThrow(/pnpm test:e2e/);
  });

  it("accepts a checkout with electron-vite's main output", () => {
    const worktree = temporaryCheckout();
    const main = join(worktree, "out", "main");
    mkdirSync(main, { recursive: true });
    writeFileSync(join(main, "index.js"), "// built main entry");

    expect(builtAppDir(worktree)).toBe(worktree);
  });

  it("makes the e2e command build before starting Playwright", () => {
    const packageJson = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(packageJson.scripts["test:e2e"]).toMatch(/^pnpm build && playwright test$/);
  });
});

/**
 * The hermetic launch's rule that no journey sends a seeded credential or
 * copied phone push to a real service (docs/e2e-contracts.md, INF-9451):
 * without an explicit stand-in, allowance reads and phone pushes go to a
 * loopback port nothing listens on (9, discard).
 */
describe("the hermetic environment", () => {
  it("sends a seeded Claude login's allowance read to a port nothing listens on", () => {
    const dir = scratchDir("infinitary-e2e-launch-env-");
    const env = hermeticEnv({ userDataDir: dir, homeDir: dir, loopbackPort: "40123" });

    // Read as the app reads it; with nothing named the sensor asks CLAUDE_USAGE_URL.
    const asked = readStandIns(false, env).quotaEndpoints?.claudeUsageUrl ?? CLAUDE_USAGE_URL;

    expect(new URL(asked).origin).toBe("http://127.0.0.1:9");
  });

  it("sends phone pushes to the dead loopback relay instead of Infinitary's relay", () => {
    const dir = temporaryCheckout();
    const env = hermeticEnv({ userDataDir: dir, homeDir: dir, loopbackPort: "40123" });

    const asked = readStandIns(false, env).pushRelayUrl ?? PHONE_PUSH_RELAY;

    expect(asked).toBe("http://127.0.0.1:9/v1/push");
  });
});

/**
 * Intent: the Cursor backend's live check (outside request #379) runs only
 * on a store the isolated launcher made and ran the app on
 * (`tests/helpers/launchedStore.ts`). A data or work folder the caller or
 * the runner's own environment names would win over that store, so the app
 * could open another folder, possibly the person's own or a computer's
 * joined work, before the reference's check after it starts.
 */
describe("a launch that leaves a store reference", () => {
  // The parent folder does not exist, so a launch the refusal let through
  // would fail making its store, before any app starts.
  const parent = () => join(temporaryCheckout(), "missing");

  it("is refused before anything starts when its caller names another data folder", async () => {
    const other = temporaryCheckout();
    const named = [
      [{ userDataDir: other }, "userDataDir"],
      [{ env: { INFINITARY_USER_DATA_DIR: other } }, "INFINITARY_USER_DATA_DIR"],
      [{ env: { FM3000_USER_DATA_DIR: "" } }, "FM3000_USER_DATA_DIR"],
      [{ env: { INFINITARY_HELPER_DATA_DIR: other } }, "INFINITARY_HELPER_DATA_DIR"],
      [{ env: { FM3000_HELPER_DATA_DIR: other } }, "FM3000_HELPER_DATA_DIR"],
      [{ args: [`--user-data-dir=${other}`] }, `--user-data-dir=${other}`],
      [{ args: ["-user-data-dir", other] }, "-user-data-dir"],
    ] as const;
    for (const [options, name] of named) {
      await expect(launchApp({ storeReference: { parent: parent() }, ...options })).rejects.toThrow(
        `A store reference goes only in a data folder this launch makes; it names another: ${name}.`,
      );
    }
  });

  it("is not refused when nothing else names a data folder", async () => {
    const failure = await launchApp({
      storeReference: { parent: parent() },
      env: { INFINITARY_LANGUAGE: "en" },
      args: ["--force-device-scale-factor=2"],
    }).catch((caught: Error) => caught);
    // It failed past the refusal: on the missing parent, or on a checkout not built.
    expect(String(failure)).toMatch(/ENOENT|E2E requires a built Electron app/);
  });

  it("runs the app's work in the folder it names, whatever work folder the runner's own environment names", () => {
    const dir = temporaryCheckout();
    const joined = join(dir, "joined-work");
    vi.stubEnv("INFINITARY_HELPER_DATA_DIR", joined);
    vi.stubEnv("FM3000_HELPER_DATA_DIR", joined);
    const store = join(dir, "infinitary-store-a1");
    const workDir = join(store, "work");
    const env = hermeticEnv({ userDataDir: store, homeDir: dir, loopbackPort: "40123", workDir });

    // Read as the app's window and its work read it, and under each name a background run carries.
    expect(helperPlace({ packaged: false, flavor: "dev", appData: dir, env }).dataDir).toBe(
      workDir,
    );
    expect(SETTING_PREFIXES.map((prefix) => env[`${prefix}HELPER_DATA_DIR`])).toEqual([
      workDir,
      workDir,
    ]);
  });
});
