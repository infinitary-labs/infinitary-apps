import fs, { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOOK_FILE_MAX_BYTES } from "@shared/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HomePersonalSet } from "./homePersonalSet";
import { PERSONAL_SET_BUDGET_BYTES, type PersonalFile, personalFingerprint } from "./personalSet";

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
 * INA-12 cause two: `HomePersonalSet.current()` checks file stamps (mtime and
 * size) off the main thread before reading `SKILL.md` contents, so unchanged
 * real skill folders are never re-read.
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

  it("coalesces concurrent current() calls and runs off the main thread", async () => {
    const home = scratchDir("infinitary-personal-concurrent-");
    plantRealSkill(home, ".agents", "gamma", "---\nname: gamma\n---\nGamma v1.\n");

    const set = new HomePersonalSet({
      enabled: () => true,
      saved: { get: () => undefined, set: () => {} },
      now: () => 200,
      home,
    });

    const readSpy = vi.spyOn(fs.promises, "readFile");
    const syncReadSpy = vi.spyOn(fs, "readFileSync");
    const syncStatSpy = vi.spyOn(fs, "statSync");
    const syncReaddirSpy = vi.spyOn(fs, "readdirSync");

    const p1 = set.current();
    const p2 = set.current();
    // Neither call has read synchronously before yielding.
    expect(readSpy).not.toHaveBeenCalled();

    const [v1, v2] = await Promise.all([p1, p2]);
    expect(syncReadSpy).not.toHaveBeenCalled();
    expect(syncStatSpy).not.toHaveBeenCalled();
    expect(syncReaddirSpy).not.toHaveBeenCalled();
    expect(v1.version.version).toBe(v2.version.version);
    expect(readSpy).toHaveBeenCalledTimes(2);
  });
});
