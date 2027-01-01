import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RepoDelivery } from "@shared/repos";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { unclampedQos } from "../../../tests/helpers/unclampedQos";
import { homeProjectReadings } from "../homeProjectGit";
import { APP_GIT_EMAIL, APP_GIT_NAME } from "./git";
import { WorkspaceService } from "./workspaceService";

vi.mock("../utilityQos", async (importOriginal) => unclampedQos(importOriginal));

vi.setConfig({ testTimeout: 5_000 });

const git = (dir: string, args: string[]) =>
  execFileSync(
    "git",
    ["-C", dir, "-c", `user.name=${APP_GIT_NAME}`, "-c", `user.email=${APP_GIT_EMAIL}`, ...args],
    { encoding: "utf8" },
  ).trim();

// Issue #1577: a task whose merges stay on the computer measures reviews and
// change counts from the local branch a merge lands in, never from the hosted
// copy that local merges leave behind; every other task reads as before. The
// pull request's review asked that the task's own delivery decide, not its
// project's, since a task ships at its own.
describe("local-only reviews measure from the landing branch (#1577)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A clone whose local main holds three merged changes its hosted copy does not, and a task branch adding one file. */
  function project() {
    vi.stubEnv("HOME", scratchDir("landing-review-home-"));
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    const root = mkdtempSync(join(tmpdir(), "landing-review-"));
    dirs.push(root);
    const hosted = join(root, "hosted.git");
    const dir = join(root, "project");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", hosted]);
    execFileSync("git", ["clone", "-q", hosted, dir], { stdio: "pipe" });
    writeFileSync(join(dir, "README.md"), "meter\n");
    git(dir, ["add", "README.md"]);
    git(dir, ["commit", "-q", "-m", "first"]);
    git(dir, ["push", "-q", "origin", "main"]);
    for (const name of ["totals.ts", "exports.ts", "meter.ts"]) {
      writeFileSync(join(dir, name), `export const ${name.split(".")[0]} = 1;\n`);
      git(dir, ["add", name]);
      git(dir, ["commit", "-q", "-m", `merge ${name}`]);
    }
    const main = git(dir, ["rev-parse", "main"]);
    git(dir, ["checkout", "-q", "-b", "inf/footer"]);
    writeFileSync(join(dir, "footer.ts"), "export const footer = 1;\nexport const year = 2026;\n");
    git(dir, ["add", "footer.ts"]);
    git(dir, ["commit", "-q", "-m", "feat: footer"]);
    const head = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "main"]);
    return { dir, main, head };
  }

  const TASK = "footer-task";

  /**
   * The home's readings for one project and one task, as `homeProjectReadings`
   * wires them: the task's own delivery when it has one, else its project's.
   */
  function home(dir: string, project: RepoDelivery, task?: RepoDelivery, workingBranch?: string) {
    const record = { id: TASK, shape: task ? { policies: { delivery: task } } : {} };
    const ws = new WorkspaceService({} as never, {
      pool: false,
      ...homeProjectReadings(
        () => ({ get: (id: string) => (id === TASK ? record : undefined) }) as never,
        () => ({ list: () => [{ path: dir, delivery: project, workingBranch }] }) as never,
      ),
    });
    return {
      ws,
      /** What the review, the merge card's count and the change reading take for the task's head. */
      async read(head: string) {
        const base = await ws.taskReviewBase(dir, TASK, false);
        return {
          base,
          files: await ws.reviewChangedFiles(dir, head, undefined, base),
          lines: await ws.changeLines(dir, head, undefined, base),
          reading: await ws.reviewChangeReading(dir, head, base, [], false),
        };
      },
    };
  }

  it("lists only the task's file and its own lines while local main is ahead of origin/main", async () => {
    const { dir, main, head } = project();
    const local = home(dir, "local-only");
    const read = await local.read(head);
    expect(read.base).toBe("refs/heads/main");
    expect(read.files).toEqual(["footer.ts"]);
    expect(read.lines).toMatchObject({ base: main, added: 2, deleted: 0 });
    expect(await local.ws.reviewForkPoint(dir, head, read.base)).toBe(main);
    // Once the hosted copy catches up, a pull-request task reads the same change.
    git(dir, ["push", "-q", "origin", "main"]);
    git(dir, ["fetch", "-q", "origin"]);
    expect(read.reading).toBe((await home(dir, "direct-pr").read(head)).reading);
  });

  it("still measures a pull-request task from the hosted copy", async () => {
    const { dir, head } = project();
    const read = await home(dir, "direct-pr").read(head);
    expect(read.base).toBeUndefined();
    expect(read.files).toEqual(["exports.ts", "footer.ts", "meter.ts", "totals.ts"]);
    expect(read.lines).toMatchObject({ base: git(dir, ["rev-parse", "origin/main"]), added: 5 });
  });

  // The pull request's review: such a task starts from local main, so its pull request
  // carries the earlier local merges too, and the review must list what the merge publishes.
  it("measures a task that opens a pull request in a local-only project from the hosted copy", async () => {
    const { dir, head } = project();
    const read = await home(dir, "local-only", "direct-pr").read(head);
    expect(read.base).toBeUndefined();
    expect(read.files).toEqual(["exports.ts", "footer.ts", "meter.ts", "totals.ts"]);
    expect(read.lines).toMatchObject({ added: 5 });
  });

  // The pull request's review: a task moved to local-only, as Not now on the fork card
  // moves them (docs/forge.md), lands on local main whatever its project is set to.
  it("measures a local-only task in a pull-request project from local main", async () => {
    const { dir, main, head } = project();
    const read = await home(dir, "direct-pr", "local-only").read(head);
    expect(read.base).toBe("refs/heads/main");
    expect(read.files).toEqual(["footer.ts"]);
    expect(read.lines).toMatchObject({ base: main, added: 2 });
  });

  it("reads only the hosted copy for a reading that names no task", async () => {
    const { dir, head } = project();
    const { ws } = home(dir, "local-only");
    expect(await ws.reviewChangedFiles(dir, head)).toEqual([
      "exports.ts",
      "footer.ts",
      "meter.ts",
      "totals.ts",
    ]);
  });

  // The review of #1577's first fix: a start takes origin's copy where it is ahead of the local
  // branch (`dispatchBase`), so the change is measured from there, never from the older local branch.
  it("measures from the hosted copy where it is ahead of local main", async () => {
    const { dir, main, head } = project();
    git(dir, ["update-ref", "refs/heads/main", git(dir, ["rev-parse", "origin/main"])]);
    git(dir, ["update-ref", "refs/remotes/origin/main", main]);
    const read = await home(dir, "local-only").read(head);
    expect(read.base).toBeUndefined();
    expect(read.files).toEqual(["footer.ts"]);
    expect(read.lines).toMatchObject({ base: main, added: 2 });
  });

  it("measures from the hosted copy where local main has diverged from it", async () => {
    const { dir, main, head } = project();
    git(dir, ["update-ref", "refs/remotes/origin/main", main]);
    git(dir, ["reset", "-q", "--hard", "HEAD~3"]);
    writeFileSync(join(dir, "hotfix.ts"), "export const hotfix = 1;\n");
    git(dir, ["add", "hotfix.ts"]);
    git(dir, ["commit", "-q", "-m", "merge hotfix.ts"]);
    const read = await home(dir, "local-only").read(head);
    expect(read.base).toBeUndefined();
    expect(read.files).toEqual(["footer.ts"]);
    expect(read.lines).toMatchObject({ base: main, added: 2 });
  });

  it("measures from a local working branch ahead of its hosted copy", async () => {
    const { dir, main, head } = project();
    git(dir, ["branch", "staging", "main"]);
    git(dir, ["update-ref", "refs/remotes/origin/staging", "origin/main"]);
    const read = await home(dir, "local-only", undefined, "staging").read(head);
    expect(read.base).toBe("refs/heads/staging");
    expect(read.files).toEqual(["footer.ts"]);
    expect(read.lines).toMatchObject({ base: main, added: 2 });
  });
});
