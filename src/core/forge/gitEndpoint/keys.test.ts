import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { GitKeys } from "./keys";

// Intent: a git key file is written off the main thread, since a new file can wait on the disk
// for as long as the system holds it, and the git that needs it waits for it. A write that fails
// fails that git's start, the file stays its owner's alone, and a key opens nothing until its file
// is there.

function keysIn(): { dir: string; keys: GitKeys } {
  const dir = join(scratchDir("infinitary-git-keys-"), "keys");
  return { dir, keys: new GitKeys(dir) };
}

const keyOf = (file: string) => readFileSync(file, "utf8").trim();

describe("a git key file", () => {
  it("is its owner's alone, written once for a task however many ask at once", async () => {
    const { keys } = keysIn();
    const [first, second] = await Promise.all([keys.task("task-a"), keys.task("task-a")]);
    expect(second).toBe(first);
    expect(statSync(first).mode & 0o777).toBe(0o600);
    expect(keys.owner(keyOf(first))).toEqual({ kind: "task", taskId: "task-a" });
    const push = await keys.operation("any", "push");
    expect(statSync(push.file).mode & 0o777).toBe(0o600);
    expect(keys.owner(keyOf(push.file))).toMatchObject({ kind: "app", operation: "push" });
    keys.close();
  });

  it("fails the git waiting on it when it cannot be written, and the next ask writes a new one", async () => {
    const { dir, keys } = keysIn();
    rmSync(dir, { recursive: true, force: true });
    await expect(keys.task("task-a")).rejects.toThrow(/ENOENT/);
    await expect(keys.operation("any", "push")).rejects.toThrow(/ENOENT/);
    await expect(keys.cleanup("task-a", {}, 60_000)).rejects.toThrow(/ENOENT/);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = await keys.task("task-a");
    expect(keys.owner(keyOf(file))).toEqual({ kind: "task", taskId: "task-a" });
    keys.close();
  });

  it("opens nothing when its task closed while it was written", async () => {
    const { keys } = keysIn();
    const asked = keys.task("task-a");
    keys.revoke("task-a");
    const file = await asked;
    expect(existsSync(file)).toBe(false);
    const again = await keys.task("task-a");
    expect(again).not.toBe(file);
    keys.close();
  });
});
