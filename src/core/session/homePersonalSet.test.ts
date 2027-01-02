import fs, { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOOK_FILE_MAX_BYTES } from "@shared/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installClaudePlugin } from "../../../tests/helpers/claudePluginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HomePersonalSet } from "./homePersonalSet";
import { PERSONAL_SET_BUDGET_BYTES, type PersonalFile, personalFingerprint } from "./personalSet";
import { PERSONAL_FILE_BYTES } from "./personalResources";

/**
 * INF-11292's plan, part personal-hooks: the approved copies of a person's
 * hooks travel in the personal set, which travels whole in one order and is
 * held to half a connection frame (docs/personal-resources.md, "One set").
 * The copies count against that budget, and one past it stays out, named.
 */
describe("hook copies in the personal set", () => {
  // Each turned-on hook may name a file up to the largest a hook may name.
  const copies: PersonalFile[] = Array.from(
    { length: Math.ceil(PERSONAL_SET_BUDGET_BYTES / HOOK_FILE_MAX_BYTES) + 1 },
    (_, index) => ({
      path: `.infinitary-hooks/${index.toString(16).padStart(64, "0")}/check.sh`,
      data: Buffer.alloc(HOOK_FILE_MAX_BYTES, "#"),
      exec: true,
    }),
  );

  function homeSet(personal: boolean) {
    const home = scratchDir("infinitary-personal-hooks-");
    mkdirSync(join(home, ".claude", "skills", "review"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "skills", "review", "SKILL.md"),
      "---\nname: review\n---\n",
    );
    const logged: string[] = [];
    const set = new HomePersonalSet({
      enabled: () => personal,
      saved: { get: () => undefined, set: () => {} },
      now: () => 7,
      home,
      hooks: { enabled: () => true, files: () => copies },
      log: (line) => logged.push(line),
    });
    return { set, logged };
  }

  for (const personal of [true, false])
    it(`keeps the set within its budget and names the copies left out, personal resources ${personal ? "on" : "off"}`, async () => {
      const { set, logged } = homeSet(personal);
      const { version, files } = await set.read();
      const bytes = files.reduce((sum, file) => sum + file.data.length, 0);
      expect(bytes).toBeLessThanOrEqual(PERSONAL_SET_BUDGET_BYTES);
      const sent = new Set(files.map((file) => file.path));
      const left = copies.filter((copy) => !sent.has(copy.path)).map((copy) => copy.path);
      expect(left.length).toBeGreaterThan(0);
      expect(files[0]?.path).toBe(copies[0]?.path);
      expect(logged.join("\n")).toContain(left.at(-1));
      expect(version.version).toBe(personalFingerprint(files));
      expect((await set.current()).version.version).toBe(version.version);
    });
});

/**
 * `HomePersonalSet.current()` checks file stamps (mtime and size) off the main
 * thread before reading `SKILL.md` contents, so unchanged real skill folders
 * are never re-read, and `current()`/`read()` agree across edge cases.
 */
describe("stamp-checked off-main-thread version reads with real skill folders", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function plantRealSkill(home: string, root: ".agents" | ".claude", name: string, body: string) {
    const dir = join(home, root, "skills", name);
    mkdirSync(join(dir, "references"), { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), body);
    writeFileSync(join(dir, "references", "guide.md"), `Guide for ${name}\n`);
    return dir;
  }

  it("skips re-reading SKILL.md when mtime and size are unchanged, and re-reads only the edited skill", async () => {
    const home = scratchDir("infinitary-personal-stamps-");
    writeFileSync(join(home, "AGENTS.md"), "Personal rules.\n");
    const alphaDir = plantRealSkill(home, ".agents", "alpha", "---\nname: alpha\n---\nAlpha v1.\n");
    plantRealSkill(home, ".claude", "beta", "---\nname: beta\n---\nBeta v1.\n");

    let saved: { version: string; since: number } | undefined;
    const set = new HomePersonalSet({
      enabled: () => true,
      saved: { get: () => saved, set: (seen) => (saved = seen) },
      now: () => 100,
      home,
    });

    const readSpy = vi.spyOn(fs.promises, "readFile");
    const syncReadSpy = vi.spyOn(fs, "readFileSync");
    const syncStatSpy = vi.spyOn(fs, "statSync");
    const syncReaddirSpy = vi.spyOn(fs, "readdirSync");

    // First scan reads AGENTS.md and all skill files once, without sync fs calls.
    const first = await set.current();
    expect(syncReadSpy).not.toHaveBeenCalled();
    expect(syncStatSpy).not.toHaveBeenCalled();
    expect(syncReaddirSpy).not.toHaveBeenCalled();
    expect(readSpy.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(first.version.version).toBe(personalFingerprint((await set.read()).files));

    // Second scan with unchanged mtime and size reads zero files and makes no sync fs calls.
    readSpy.mockClear();
    syncReadSpy.mockClear();
    syncStatSpy.mockClear();
    syncReaddirSpy.mockClear();
    const second = await set.current();
    expect(syncReadSpy).not.toHaveBeenCalled();
    expect(syncStatSpy).not.toHaveBeenCalled();
    expect(syncReaddirSpy).not.toHaveBeenCalled();
    expect(readSpy).not.toHaveBeenCalled();
    expect(second.version.version).toBe(first.version.version);

    // Editing one SKILL.md re-reads only that file and updates the version.
    writeFileSync(join(alphaDir, "SKILL.md"), "---\nname: alpha\n---\nAlpha v2 with more text.\n");
    readSpy.mockClear();
    const third = await set.current();
    expect(readSpy.mock.calls.map((call) => String(call[0]))).toEqual([join(alphaDir, "SKILL.md")]);
    expect(third.version.version).not.toBe(first.version.version);
    expect(third.version.version).toBe(personalFingerprint((await set.read()).files));
  });

  it("queues a shared follow-up scan when calls arrive mid-scan and sees edits/hooks made during the first scan", async () => {
    const home = scratchDir("infinitary-personal-concurrent-");
    const gammaDir = plantRealSkill(home, ".agents", "gamma", "---\nname: gamma\n---\nGamma v1.\n");

    let hookOn = false;
    let pluginCalls = 0;

    const set = new HomePersonalSet({
      enabled: () => true,
      saved: { get: () => undefined, set: () => {} },
      now: () => 200,
      home,
      plugins: async () => {
        pluginCalls += 1;
        return undefined;
      },
      hooks: {
        enabled: () => hookOn,
        files: () => [
          { path: ".infinitary-hooks/abc/hook.sh", data: Buffer.from("echo hi"), exec: true },
        ],
      },
    });

    const syncReadSpy = vi.spyOn(fs, "readFileSync");
    const syncStatSpy = vi.spyOn(fs, "statSync");
    const syncReaddirSpy = vi.spyOn(fs, "readdirSync");

    let notifyReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      notifyReadStarted = resolve;
    });
    let releaseFirstRead!: () => void;
    const firstReadGate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });

    const origReadFile = fs.promises.readFile.bind(fs.promises);
    let intercepted = false;
    vi.spyOn(fs.promises, "readFile").mockImplementation((async (
      ...args: Parameters<typeof fs.promises.readFile>
    ) => {
      if (!intercepted && String(args[0]) === join(gammaDir, "SKILL.md")) {
        intercepted = true;
        notifyReadStarted();
        await firstReadGate;
        return Buffer.from("---\nname: gamma\n---\nGamma v1.\n");
      }
      return origReadFile(...args);
    }) as typeof fs.promises.readFile);

    // Start scan 1 and wait until it is mid-scan inside readFile (after hookFiles(true) ran).
    const p1 = set.current();
    await readStarted;

    // Edit the skill and turn on a hook while scan 1 is in flight, then issue two calls.
    writeFileSync(join(gammaDir, "SKILL.md"), "---\nname: gamma\n---\nGamma v2.\n");
    hookOn = true;
    const p2 = set.current();
    const p3 = set.current();

    releaseFirstRead();
    const [v1, v2, v3] = await Promise.all([p1, p2, p3]);
    expect(syncReadSpy).not.toHaveBeenCalled();
    expect(syncStatSpy).not.toHaveBeenCalled();
    expect(syncReaddirSpy).not.toHaveBeenCalled();
    // p2 and p3 share one follow-up scan (pluginCalls === 2) and both see the new version.
    expect(pluginCalls).toBe(2);
    expect(v2.version.version).toBe(v3.version.version);
    expect(v2.version.version).toBe((await set.read()).version.version);
    expect(v1.version.version).not.toBe(v2.version.version);
  });

  it("never records an older slow scan over a newer read()", async () => {
    const home = scratchDir("infinitary-personal-stale-");
    const dir = plantRealSkill(home, ".agents", "delta", "---\nname: delta\n---\nDelta v1.\n");

    let releaseSlowScan!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowScan = resolve;
    });
    let pluginCalls = 0;

    let saved: { version: string; since: number } | undefined;
    const seenVersions: string[] = [];
    const set = new HomePersonalSet({
      enabled: () => true,
      saved: {
        get: () => saved,
        set: (seen) => {
          saved = seen;
          seenVersions.push(seen.version);
        },
      },
      now: () => 300,
      home,
      plugins: async () => {
        pluginCalls += 1;
        if (pluginCalls === 1) await slowGate;
        return undefined;
      },
    });

    const slowCurrent = set.current();
    writeFileSync(join(dir, "SKILL.md"), "---\nname: delta\n---\nDelta v2.\n");
    const newerRead = await set.read();
    releaseSlowScan();
    const slowResult = await slowCurrent;

    expect(saved?.version).toBe(newerRead.version.version);
    expect(seenVersions).toEqual([newerRead.version.version]);
    expect(slowResult.version.version).toBe(newerRead.version.version);
  });

  it("matches read() when ~/.agents/skills has an oversized SKILL.md shadowed by ~/.claude/skills", async () => {
    const home = scratchDir("infinitary-personal-oversized-shadow-");
    plantRealSkill(home, ".agents", "dup", "x".repeat(PERSONAL_FILE_BYTES + 1));
    plantRealSkill(home, ".claude", "dup", "---\nname: dup\n---\nClaude dup.\n");

    const set = new HomePersonalSet({
      enabled: () => true,
      saved: { get: () => undefined, set: () => {} },
      now: () => 400,
      home,
    });

    const cur = await set.current();
    const full = await set.read();
    expect(full.files).toEqual([]);
    expect(cur.version.version).toBe(full.version.version);
  });

  it("matches read() across 257 skills when the first skill's SKILL.md is oversized", async () => {
    const home = scratchDir("infinitary-personal-257-");
    plantRealSkill(home, ".agents", "skill-000", "x".repeat(PERSONAL_FILE_BYTES + 1));
    for (let i = 1; i <= 256; i++) {
      const name = `skill-${String(i).padStart(3, "0")}`;
      const dir = join(home, ".agents", "skills", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\n---\n`);
    }

    const set = new HomePersonalSet({
      enabled: () => true,
      saved: { get: () => undefined, set: () => {} },
      now: () => 500,
      home,
    });

    const cur = await set.current();
    const full = await set.read();
    expect(full.files.length).toBe(255);
    expect(cur.version.version).toBe(full.version.version);
  });

  it("matches read() when SKILL.md is unreadable while sibling files in its folder are readable", async () => {
    const home = scratchDir("infinitary-personal-unreadable-");
    const dir = plantRealSkill(home, ".agents", "locked", "---\nname: locked\n---\n");
    chmodSync(join(dir, "SKILL.md"), 0o000);
    try {
      const set = new HomePersonalSet({
        enabled: () => true,
        saved: { get: () => undefined, set: () => {} },
        now: () => 600,
        home,
      });

      const cur = await set.current();
      const full = await set.read();
      expect(full.files).toEqual([]);
      expect(cur.version.version).toBe(full.version.version);
    } finally {
      chmodSync(join(dir, "SKILL.md"), 0o644);
    }
  });

  it("matches read() with a turned-on Claude Code plugin", async () => {
    const home = scratchDir("infinitary-personal-with-plugin-");
    plantRealSkill(home, ".agents", "alpha", "---\nname: alpha\n---\nAlpha.\n");
    const plugin = installClaudePlugin(home, { name: "claude-security" });

    const set = new HomePersonalSet({
      enabled: () => true,
      saved: { get: () => undefined, set: () => {} },
      now: () => 700,
      home,
      plugins: async () => ({ plugins: { [plugin.id]: true }, skillsDir: true }),
    });

    const cur = await set.current();
    const full = await set.read();
    expect(full.files.some((file) => file.path.includes(plugin.id))).toBe(true);
    expect(cur.version.version).toBe(full.version.version);
  });
});
