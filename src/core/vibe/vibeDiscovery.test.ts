import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { createVibeRuntime } from "./provider";
import {
  buildThinkingLevelMap,
  clearVibeModelsCache,
  discoverVibeModels,
  isVibeAcpAvailable,
  modelFromDiscovery,
  VIBE_PROVIDER_ID,
} from "./provider-models";
import { VibeSessionPool } from "./provider-session";

/**
 * Intent: INA-6 asks for live model and thinking discovery from vibe-acp's
 * config options with no model prompt, a 60-second cache, no hardcoded model
 * ids or starter slots, offered-level mapping only, and candidate availability.
 * The fake ACP process stands in for vibe-acp.
 */

const FAKE = join(import.meta.dirname, "fixtures", "fakeAgent.mjs");

function fakeBin(dir: string, args: string[] = []): string {
  const bin = join(dir, "vibe-acp");
  const extra = args.map((arg) => `"${arg}"`).join(" ");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${extra} "$@"\n`, {
    mode: 0o755,
  });
  chmodSync(bin, 0o755);
  return bin;
}

function scratch(prefix: string): string {
  return scratchDir(prefix);
}

describe("Mistral Vibe model and thinking discovery", () => {
  it("discovers models and thinking levels live without prompting", async () => {
    const dir = scratch("infinitary-vibe-discover-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const env = { ...hostEnv(), VIBE_HOME: home };
      const models = await discoverVibeModels({
        cwd: dir,
        command: process.execPath,
        args: [FAKE, "--report", report],
        env,
        fresh: true,
      });
      expect(models.map((m) => m.id)).toEqual(["fake-one", "fake-two"]);
      expect(models[0]?.provider).toBe(VIBE_PROVIDER_ID);
      expect(models[0]?.reasoning).toBe(true);
      expect(models[0]?.thinkingLevelMap).toMatchObject({
        off: "off",
        low: "low",
        high: "high",
        minimal: null,
        medium: null,
        xhigh: null,
        max: null,
      });
      expect(existsSync(home)).toBe(true);
      const parsed = JSON.parse(readFileSync(report, "utf8")) as { prompts: unknown[] };
      expect(parsed.prompts).toEqual([]);
      expect(
        modelFromDiscovery({ id: "plain", name: "Plain", thinkingLevels: ["off"] }).reasoning,
      ).toBe(false);
      expect(buildThinkingLevelMap(["off"])).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns only the advertised model instead of a hardcoded list", async () => {
    const dir = scratch("infinitary-vibe-discover-live-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const models = await discoverVibeModels({
        cwd: dir,
        command: process.execPath,
        args: [FAKE, "--model-id", "live-only-model", "--report", report],
        env: { ...hostEnv(), VIBE_HOME: home },
        fresh: true,
      });
      expect(models.map((m) => m.id)).toEqual(["live-only-model"]);
      const parsed = JSON.parse(readFileSync(report, "utf8")) as { prompts: unknown[] };
      expect(parsed.prompts).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caches discovery for sixty seconds and refreshes after the window", async () => {
    const dir = scratch("infinitary-vibe-discover-cache-");
    const home = join(dir, "vibe-home");
    const spawnLog = join(dir, "spawns.jsonl");
    try {
      clearVibeModelsCache();
      const env = { ...hostEnv(), VIBE_HOME: home };
      const args = [FAKE, "--spawn-log", spawnLog];
      let now = 1_000_000;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const options = { cwd: dir, command: process.execPath, args, env };
        const first = await discoverVibeModels(options);
        expect(first.map((m) => m.id)).toEqual(["fake-one", "fake-two"]);
        const cached = await discoverVibeModels(options);
        expect(cached.map((m) => m.id)).toEqual(["fake-one", "fake-two"]);
        expect(readFileSync(spawnLog, "utf8").trim().split("\n")).toHaveLength(1);
        now += 60_001;
        const refreshed = await discoverVibeModels(options);
        expect(refreshed.map((m) => m.id)).toEqual(["fake-one", "fake-two"]);
        expect(readFileSync(spawnLog, "utf8").trim().split("\n")).toHaveLength(2);
      } finally {
        clock.mockRestore();
        clearVibeModelsCache();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("snaps an unoffered thinking level to an offered one and discloses the clamp", async () => {
    const dir = scratch("infinitary-vibe-thinking-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const env: NodeJS.ProcessEnv = {
        ...hostEnv(),
        VIBE_HOME: home,
        VIBE_ACP_BIN: process.execPath,
      };
      const pool = new VibeSessionPool({ vibeHome: home });
      const warns: string[] = [];
      const warned = vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
        warns.push(String(message));
      });
      const { provider } = createVibeRuntime({
        pool,
        env,
        args: [FAKE, "--thinking-levels", "off,high", "--report", report],
        getCwd: () => dir,
        getSettings: () => ({}),
      });
      const model = modelFromDiscovery({
        id: "fake-one",
        name: "Fake one",
        thinkingLevels: ["off", "high"],
      });
      const streamSimple = provider.streamSimple;
      if (!streamSimple) throw new Error("provider has no streamSimple");
      const stream = streamSimple(
        model,
        { messages: [{ role: "user", content: "Think", timestamp: Date.now() }] } as never,
        { reasoning: "medium" },
      );
      let done = false;
      for await (const event of stream) {
        if (event.type === "done" || event.type === "error") done = true;
      }
      expect(done).toBe(true);
      // The fake offers off and high; Pi snaps a requested medium up to high.
      expect(warns).toContain(
        '[pi-vibe-acp] Mistral Vibe model fake-one does not offer thinking level "medium"; Pi snapped it to "high".',
      );
      await pool.reset();
      const agentReport = JSON.parse(readFileSync(report, "utf8")) as {
        configOptions: Array<{ configId: string; value: string }>;
      };
      const thinkingWrites = agentReport.configOptions.filter(
        (entry) => entry.configId === "thinking",
      );
      expect(thinkingWrites.length).toBeGreaterThan(0);
      for (const write of thinkingWrites) {
        expect(["off", "high"]).toContain(write.value);
        expect(write.value).not.toBe("medium");
      }
      warned.mockRestore();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds vibe-acp on PATH as well as by VIBE_ACP_BIN and rejects .cmd", () => {
    const dir = scratch("infinitary-vibe-available-");
    try {
      const bin = fakeBin(dir);
      expect(isVibeAcpAvailable(bin, { ...hostEnv(), PATH: "" })).toBe(true);
      expect(
        isVibeAcpAvailable(undefined, {
          ...hostEnv(),
          PATH: dir,
          VIBE_ACP_BIN: undefined,
        }),
      ).toBe(true);
      expect(
        isVibeAcpAvailable("missing-vibe-acp", { ...hostEnv(), PATH: dir }, hostPlatform()),
      ).toBe(false);
      writeFileSync(join(dir, "vibe-acp.exe"), "");
      expect(isVibeAcpAvailable(undefined, { Path: dir }, "win32")).toBe(true);
      expect(isVibeAcpAvailable("vibe-acp", { PATH: dir }, "win32")).toBe(true);
      expect(isVibeAcpAvailable("vibe-acp.cmd", { PATH: dir }, "win32")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
