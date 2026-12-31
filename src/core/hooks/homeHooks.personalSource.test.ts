import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SavedHooks } from "@shared/hooks";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HomeHooks } from "./homeHooks";
import { beforeCall, type CrewHooks } from "./hookStep";

/**
 * The approved plan's hook answer, "Home" (docs/personal-resources.md, "A folder
 * for an account"): hooks stay the home's own, read from its Claude settings,
 * for every account, so a folder an account reads its instructions from adds
 * none and takes none away. Each hook is a real script, read through the
 * client library's own settings reader over fake folders.
 */
let root: string;
let home: string;
let saved: SavedHooks;
let kept: Record<string, string | undefined>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inf-hooks-source-"));
  home = join(root, "home");
  saved = { enabled: false, approved: [], written: [] };
  // The library sets the second variable as it loads, so both come back to what they were.
  kept = {
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    NoDefaultCurrentDirectoryInExePath: process.env.NoDefaultCurrentDirectoryInExePath,
  };
  // The library finds the home's own Claude folder by this variable.
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
});

afterEach(() => {
  for (const [name, value] of Object.entries(kept)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

function script(path: string, body: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const hooksOf = (command: string) => ({
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }] },
});

it("runs the home's hook for a call and never the hook of a folder an account reads from", async () => {
  const guard = script(
    join(home, ".claude", "hooks", "guard.sh"),
    'cat >/dev/null; echo "no bulk deletes" >&2; exit 2',
  );
  const marker = join(root, "folder-hook-ran");
  const competing = script(join(home, ".claude-work", "hooks", "mark.sh"), `touch ${marker}`);
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(hooksOf(guard)));
  writeFileSync(join(home, ".claude-work", "settings.json"), JSON.stringify(hooksOf(competing)));
  mkdirSync(join(root, "work"), { recursive: true });

  const hooks = new HomeHooks({
    saved: { get: () => saved, set: (next) => (saved = next) },
    copies: join(root, "userData", "hooks", "files"),
    home,
    projects: () => [],
    now: () => 1_000,
  });
  await hooks.change({ kind: "enabled", enabled: true });
  const { rows } = await hooks.view();
  expect(rows.map((row) => row.hook.command)).toEqual([guard]);
  await hooks.change({
    kind: "on",
    id: rows[0]?.hook.id ?? "",
    fingerprint: rows[0]?.hook.fingerprint ?? "",
  });

  const crew: CrewHooks = {
    runs: () => hooks.runsFor(null),
    context: { copies: hooks.copies(), owner: "task-1" },
    sessionId: () => "session-1",
  };
  const ran = await beforeCall(crew, "pi", join(root, "work"), "bash", { command: "rm -rf build" });
  expect(ran.stop?.answer).toBe("deny");
  expect(ran.stop?.words).toContain("no bulk deletes");
  expect(existsSync(marker)).toBe(false);
});
