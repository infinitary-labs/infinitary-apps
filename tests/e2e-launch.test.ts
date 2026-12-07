import { accessSync, constants, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLAUDE_USAGE_URL } from "../src/core/quota/providers/claude";
import { readStandIns } from "../src/core/standIns";
import { nvidiaSmiStandIn } from "../src/main/host/resourceGpu";
import { PHONE_PUSH_RELAY } from "../src/shared/phonePush";
import { builtAppDir, hermeticEnv, noGpuToolPath } from "./e2e/launch";
import { scratchDir } from "./helpers/scratchDirs";

const temporaryDirs: string[] = [];

function temporaryCheckout() {
  const dir = scratchDir("infinitary-e2e-launch-");
  temporaryDirs.push(dir);
  return dir;
}

afterEach(() => {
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

  it("names an inert program for the graphics reader, so no unpackaged run asks the installed one", () => {
    const dir = temporaryCheckout();
    const env = hermeticEnv({ userDataDir: dir, homeDir: dir, loopbackPort: "40123" });

    expect(nvidiaSmiStandIn(env, false)).toBe("/bin/false");
  });

  it.skipIf(process.platform === "win32")(
    "puts a no-device nvidia-smi ahead of the caller's search path on a packaged launch",
    () => {
      const dir = temporaryCheckout();
      const fallback = join(dir, "fallback-bin");
      const dirs = noGpuToolPath(dir, fallback).split(delimiter);

      expect(dirs[0]).toBe(join(dir, "no-gpu-bin"));
      expect(dirs[1]).toBe(fallback);
      expect(readFileSync(join(dirs[0] ?? "", "nvidia-smi"), "utf8")).toBe("#!/bin/sh\nexit 1\n");
      expect(() => accessSync(join(dirs[0] ?? "", "nvidia-smi"), constants.X_OK)).not.toThrow();
    },
  );
});
