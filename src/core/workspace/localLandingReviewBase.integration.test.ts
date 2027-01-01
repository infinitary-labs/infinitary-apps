import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { unclampedQos } from "../../../tests/helpers/unclampedQos";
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

// Issue #1577: a project whose merges stay on the computer measures reviews
// and change counts from the local branch a merge lands in, never from the
// hosted copy that local merges leave behind; every other project reads as before.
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

  const service = (landsLocally: boolean) =>
    new WorkspaceService({} as never, { pool: false, landsLocally: () => landsLocally });

  it("lists only the task's file and its own lines while local main is ahead of origin/main", async () => {
    const { dir, main, head } = project();
    const local = service(true);
    expect(await local.reviewChangedFiles(dir, head)).toEqual(["footer.ts"]);
    expect(await local.changeLines(dir, head)).toMatchObject({ base: main, added: 2, deleted: 0 });
    expect(await local.landingReviewBase(dir)).toBe("refs/heads/main");
    expect(await local.reviewForkPoint(dir, head)).toBe(main);
    const reading = await local.reviewChangeReading(dir, head, undefined, [], false);
    // Once the hosted copy catches up, a pull-request project reads the same change.
    git(dir, ["push", "-q", "origin", "main"]);
    git(dir, ["fetch", "-q", "origin"]);
    expect(reading).toBe(await service(false).reviewChangeReading(dir, head, undefined, [], false));
  });

  it("still measures a pull-request project from the hosted copy", async () => {
    const { dir, head } = project();
    const hosted = service(false);
    expect(await hosted.reviewChangedFiles(dir, head)).toEqual([
      "exports.ts",
      "footer.ts",
      "meter.ts",
      "totals.ts",
    ]);
    expect(await hosted.landingReviewBase(dir)).toBeUndefined();
    expect(await hosted.reviewForkPoint(dir, head)).toBe(git(dir, ["rev-parse", "origin/main"]));
  });

  // The review of #1577's first fix: a start takes origin's copy where it is ahead of the local
  // branch (`dispatchBase`), so the change is measured from there, never from the older local branch.
  it("measures from the hosted copy where it is ahead of local main", async () => {
    const { dir, main, head } = project();
    git(dir, ["update-ref", "refs/heads/main", git(dir, ["rev-parse", "origin/main"])]);
    git(dir, ["update-ref", "refs/remotes/origin/main", main]);
    const local = service(true);
    expect(await local.landingReviewBase(dir)).toBeUndefined();
    expect(await local.reviewChangedFiles(dir, head)).toEqual(["footer.ts"]);
    expect(await local.changeLines(dir, head)).toMatchObject({ base: main, added: 2 });
  });

  it("measures from the hosted copy where local main has diverged from it", async () => {
    const { dir, main, head } = project();
    git(dir, ["update-ref", "refs/remotes/origin/main", main]);
    git(dir, ["reset", "-q", "--hard", "HEAD~3"]);
    writeFileSync(join(dir, "hotfix.ts"), "export const hotfix = 1;\n");
    git(dir, ["add", "hotfix.ts"]);
    git(dir, ["commit", "-q", "-m", "merge hotfix.ts"]);
    const local = service(true);
    expect(await local.landingReviewBase(dir)).toBeUndefined();
    expect(await local.reviewChangedFiles(dir, head)).toEqual(["footer.ts"]);
    expect(await local.changeLines(dir, head)).toMatchObject({ base: main, added: 2 });
  });

  it("measures from a local working branch ahead of its hosted copy", async () => {
    const { dir, main, head } = project();
    git(dir, ["branch", "staging", "main"]);
    git(dir, ["update-ref", "refs/remotes/origin/staging", "origin/main"]);
    const local = new WorkspaceService({} as never, {
      pool: false,
      landsLocally: () => true,
      workingBranch: () => "staging",
    });
    expect(await local.workingReviewBase(dir, "staging", false)).toBe("refs/heads/staging");
    expect(await local.reviewChangedFiles(dir, head)).toEqual(["footer.ts"]);
    expect(await local.changeLines(dir, head)).toMatchObject({ base: main, added: 2 });
  });
});
