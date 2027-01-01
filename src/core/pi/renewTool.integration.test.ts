/**
 * The working copy's state a renewal compares (issue #547),
 * against real git.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { git } from "../workspace/git";
import { newestCommitMade, workingTreeDigest } from "./renewTool";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "renew-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// Intent (issue #547): only a folder with no repository is excused
// from the commit limit, so a checkout that cannot be read must not pass for one.
it("refuses to call a checkout it cannot read a folder with no repository", async () => {
  expect(await workingTreeDigest(root)).toBeUndefined();
  await git(root, ["init", "--quiet"]);
  await writeFile(join(root, ".git", "index"), "cut short");

  await expect(workingTreeDigest(root)).rejects.toThrow("Try again");
  // Here the lookup of the checkout itself fails, with another answer than "no repository".
  await writeFile(join(root, ".git", "config"), "[cut short");
  await expect(workingTreeDigest(root)).rejects.toThrow("Try again");
});

it("sees an edit inside a new file, and leaves the crewmate's index alone", async () => {
  // Intent (issue #547): a crewmate that changed only a file
  // git does not track yet has done something new since its last renewal.
  await git(root, ["init", "--quiet"]);
  await writeFile(join(root, "notes.md"), "first pass");
  const before = await workingTreeDigest(root);
  expect(before).toBeDefined();
  expect(await workingTreeDigest(root)).toBe(before);

  const objects = await git(root, ["count-objects"]);
  await writeFile(join(root, "notes.md"), "second pass");

  expect(await workingTreeDigest(root)).not.toBe(before);
  expect(await git(root, ["count-objects"])).toBe(objects);

  // A tracked file edited again differs too, with nothing added to the index.
  await git(root, ["add", "notes.md"]);
  await writeFile(join(root, "notes.md"), "third pass");
  const edited = await workingTreeDigest(root);
  await writeFile(join(root, "notes.md"), "fourth pass");
  expect(await workingTreeDigest(root)).not.toBe(edited);
});

// Intent (issue #547): two conversations in a row with no new
// commit stop renewals, so only a commit made in this copy may count.
it("names a commit made in the copy, never one it inherited, took in or replayed", async () => {
  const main = join(root, "main");
  const copy = join(root, "copy");
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  const commit = async (cwd: string, name: string, ...more: string[]) => {
    await writeFile(join(cwd, name), `${name} ${more}`);
    await git(cwd, ["add", "-A"]);
    await git(cwd, [...id, "commit", "--quiet", "-m", name, ...more]);
    return git(cwd, ["rev-parse", "HEAD"]);
  };
  expect(await newestCommitMade(root)).toBeUndefined();
  await git(root, ["init", "--quiet", "-b", "main", main]);
  await commit(main, "base");
  await git(main, ["branch", "earlier"]);
  await commit(main, "inherited");
  await git(main, ["worktree", "add", "--quiet", "-b", "task", copy]);
  expect(await newestCommitMade(copy)).toBeUndefined();

  await commit(main, "landed");
  await git(copy, ["merge", "--quiet", "--ff-only", "main"]);
  await git(copy, ["checkout", "--quiet", "--detach", "earlier"]);
  await git(copy, ["checkout", "--quiet", "task"]);
  expect(await newestCommitMade(copy)).toBeUndefined();

  const own = await commit(copy, "own");
  expect(await newestCommitMade(copy)).toBe(own);
  await commit(main, "landed later");
  await git(copy, [...id, "rebase", "--quiet", "main"]);
  await commit(main, "landed last");
  await git(copy, [...id, "merge", "--quiet", "--no-edit", "main"]);
  await git(copy, ["checkout", "--quiet", "-b", "other", "main"]);
  expect(await newestCommitMade(copy)).toBe(own);

  const next = await commit(copy, "next");
  expect(await newestCommitMade(copy)).toBe(next);
  const amended = await commit(copy, "next", "--amend");
  expect(await newestCommitMade(copy)).toBe(amended);
});
