import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { unclampedQos } from "../../../tests/helpers/unclampedQos";
import { APP_GIT_EMAIL, APP_GIT_NAME } from "./git";
import { WorkspaceService } from "./workspaceService";

vi.mock("../utilityQos", async (importOriginal) => unclampedQos(importOriginal));

// Slowest measured case was 260 ms; five times that rounds up to the 5 s floor.
vi.setConfig({ testTimeout: 5_000 });

const git = (dir: string, args: string[]) =>
  execFileSync(
    "git",
    ["-C", dir, "-c", `user.name=${APP_GIT_NAME}`, "-c", `user.email=${APP_GIT_EMAIL}`, ...args],
    { encoding: "utf8" },
  ).trim();

// A task starts from the working branch when one is set, and a missing one
// refuses the start instead of falling back to the default branch.
describe("dispatchBase working branch", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function isolated() {
    vi.stubEnv("HOME", scratchDir("working-branch-home-"));
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    const dir = mkdtempSync(join(tmpdir(), "working-branch-"));
    dirs.push(dir);
    return dir;
  }

  it("starts from staging and refuses a name that is not a branch", async () => {
    const dir = isolated();
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "main"]);
    const main = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "-b", "staging"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "staging"]);
    const staging = git(dir, ["rev-parse", "HEAD"]);
    expect(staging).not.toBe(main);
    const at = (name: string | undefined) =>
      new WorkspaceService({} as never, { pool: false, workingBranch: () => name });
    expect((await at("staging").dispatchBase(dir)).sha).toBe(staging);
    expect((await at(undefined).dispatchBase(dir)).sha).toBe(main);
    await expect(at("absent").dispatchBase(dir)).rejects.toThrow(/absent/);
  });

  // A repository's own .infinitary files are read from its default branch
  // even while work goes into another one (docs/forge.md, "The working branch").
  it("reads the default branch for a project's own files while staging is set", async () => {
    const dir = isolated();
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "main"]);
    const main = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "-b", "staging"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "staging"]);
    const service = new WorkspaceService({} as never, {
      pool: false,
      workingBranch: () => "staging",
    });
    expect(await service.projectFilesHead(dir, false)).toMatchObject({ sha: main });
  });

  // Each registered repository is looked at every minute, and the main thread
  // paid for each git that look started (docs/project-files.md, "Reading the files").
  describe("the look for a moved default branch", () => {
    const commitHere = (dir: string) =>
      git(dir, ["commit", "-q", "--allow-empty", "-m", "made here"]);

    /** A clone, every branch packed, then what `before` makes of it, and the look at it. */
    async function looked(before: (dir: string) => void = () => undefined) {
      const origin = isolated();
      git(origin, ["init", "-q", "-b", "main"]);
      git(origin, ["commit", "-q", "--allow-empty", "-m", "first"]);
      git(origin, ["checkout", "-q", "-b", "next"]);
      git(origin, ["commit", "-q", "--allow-empty", "-m", "next"]);
      git(origin, ["checkout", "-q", "main"]);
      const dir = isolated();
      git(dir, ["clone", "-q", origin, "."]);
      git(dir, ["pack-refs", "--all"]);
      before(dir);
      const service = new WorkspaceService({} as never, { pool: false });
      const look = async () => (await service.projectFilesHead(dir, false, true)).sha;
      for (let times = 0; times < 2; times += 1) await look();
      return { origin, dir, look, service };
    }

    it("starts no git while the branch stays", async () => {
      const { dir, look } = await looked();
      const head = git(dir, ["rev-parse", "main"]);
      const started = join(isolated(), "git-starts");
      vi.stubEnv("GIT_TRACE2_EVENT", started);
      expect([await look(), await look()]).toEqual([head, head]);
      expect(existsSync(started)).toBe(false);
    });

    it.each<[string, (dir: string, origin: string) => void, string]>([
      [
        "a fetch brings a commit",
        (dir, origin) => {
          git(origin, ["commit", "-q", "--allow-empty", "-m", "second"]);
          git(dir, ["fetch", "-q"]);
        },
        "origin/main",
      ],
      ["a commit is made here", (dir) => commitHere(dir), "main"],
      [
        "it moves and is packed before the next look",
        (dir) => {
          git(dir, ["update-ref", "refs/remotes/origin/main", "refs/remotes/origin/next"]);
          git(dir, ["pack-refs", "--all"]);
        },
        "origin/main",
      ],
      [
        "another branch becomes the default",
        (dir) => git(dir, ["remote", "set-head", "origin", "next"]),
        "origin/next",
      ],
    ])("reads the branch again when %s", async (_, change, now) => {
      const { dir, origin, look } = await looked();
      change(dir, origin);
      expect(await look()).toBe(git(dir, ["rev-parse", now]));
    });

    // A commit made here counts once git sees that origin's is behind it, and
    // these are the files, beside the commits, that tell git so.
    it.each<[string, (dir: string) => void, (dir: string) => void]>([
      [
        "a shallow boundary",
        (dir) =>
          writeFileSync(join(dir, ".git", "shallow"), `${git(dir, ["rev-parse", "main"])}\n`),
        (dir) => rmSync(join(dir, ".git", "shallow")),
      ],
      [
        "a replaced commit",
        (dir) => git(dir, ["replace", "--graft", "main"]),
        (dir) => git(dir, ["replace", "-d", git(dir, ["rev-parse", "main"])]),
      ],
      [
        "a graft",
        (dir) =>
          writeFileSync(
            join(dir, ".git", "info", "grafts"),
            `${git(dir, ["rev-parse", "main"])}\n`,
          ),
        (dir) => rmSync(join(dir, ".git", "info", "grafts")),
      ],
    ])("reads the branch again when %s no longer hides its history", async (_, hide, show) => {
      const { dir, look } = await looked((clone) => {
        commitHere(clone);
        hide(clone);
      });
      expect(await look()).toBe(git(dir, ["rev-parse", "origin/main"]));
      show(dir);
      expect(await look()).toBe(git(dir, ["rev-parse", "main"]));
    });

    // Git's failure to read a commit leaves the answer it gives without it,
    // and no file beside the commits tells that git can read it again. Git
    // ends with another code where a commit is missing than where it is damaged.
    describe.each([
      ["missing", 0],
      ["cut short", 0.5],
    ])("where a commit is %s", (_, left) => {
      it.each<[string, (dir: string) => string, string, string]>([
        [
          "a commit on the way from origin's to the one here",
          (dir) => {
            commitHere(dir);
            commitHere(dir);
            return "main~1";
          },
          "origin/main",
          "main",
        ],
        [
          "the commit here",
          (dir) => {
            commitHere(dir);
            return "main";
          },
          "origin/main",
          "main",
        ],
        [
          "origin's commit",
          (dir) => {
            git(dir, ["update-ref", "refs/remotes/origin/main", "refs/remotes/origin/next"]);
            return "origin/main";
          },
          "main",
          "origin/main",
        ],
        [
          "the branch it passed over for another usual one",
          (dir) => {
            git(dir, ["update-ref", "refs/remotes/origin/master", "main"]);
            git(dir, ["update-ref", "refs/remotes/origin/main", "refs/remotes/origin/next"]);
            git(dir, ["remote", "set-head", "origin", "--delete"]);
            git(dir, ["checkout", "-q", "--detach"]);
            git(dir, ["branch", "-q", "-D", "main"]);
            return "origin/main";
          },
          "origin/master",
          "origin/main",
        ],
      ])("reads the branch again once git can read %s", async (_, prepare, without, now) => {
        let damaged = "";
        const { dir, look } = await looked((clone) => {
          const commit = git(clone, ["rev-parse", prepare(clone)]);
          damaged = join(clone, ".git", "objects", commit.slice(0, 2), commit.slice(2));
          renameSync(damaged, `${damaged}-whole`);
          const whole = readFileSync(`${damaged}-whole`);
          if (left) writeFileSync(damaged, whole.subarray(0, whole.length * left));
        });
        expect(await look()).toBe(git(dir, ["rev-parse", without]));
        renameSync(`${damaged}-whole`, damaged);
        expect(await look()).toBe(git(dir, ["rev-parse", now]));
      });
    });

    it("reads the branch again once git can list the remotes", async () => {
      const shared = join(isolated(), "shared-config");
      const { dir, look } = await looked((clone) => {
        git(clone, ["update-ref", "refs/remotes/origin/main", "refs/remotes/origin/next"]);
        git(clone, ["config", "include.path", shared]);
        git(clone, ["config", "--file", shared, "remote.origin.prune", "neither yes nor no"]);
      });
      expect(await look()).toBe(git(dir, ["rev-parse", "main"]));
      git(dir, ["config", "--file", shared, "--unset", "remote.origin.prune"]);
      expect(await look()).toBe(git(dir, ["rev-parse", "origin/main"]));
    });

    it.each(["refs/tags/origin/next", "refs/origin/next"])(
      "reads the branch again when %s takes the name origin's has",
      async (taking) => {
        const { dir, look } = await looked((clone) => {
          git(clone, ["remote", "set-head", "origin", "next"]);
        });
        expect(await look()).toBe(git(dir, ["rev-parse", "origin/next"]));
        git(dir, ["update-ref", taking, "main"]);
        expect(await look()).toBe(git(dir, ["rev-parse", "origin/main"]));
        await look();
        // Deleting it as a tag would write packed-refs again too.
        git(dir, ["update-ref", "-d", taking]);
        expect(await look()).toBe(git(dir, ["rev-parse", "origin/next"]));
      },
    );

    // Whether a branch ahead of origin's is where work goes is for git's
    // configuration to say, which may lie in any file.
    it("asks git every time while the branch here is ahead", async () => {
      const shared = join(isolated(), "shared-config");
      const { dir, look } = await looked((clone) => {
        commitHere(clone);
        git(clone, ["config", "include.path", shared]);
      });
      expect(await look()).toBe(git(dir, ["rev-parse", "main"]));
      git(dir, ["config", "--file", shared, "remote.origin.pushurl", "/somewhere/else"]);
      for (let times = 0; times < 2; times += 1)
        expect(await look()).toBe(git(dir, ["rev-parse", "origin/main"]));
      git(dir, ["config", "--file", shared, "--unset", "remote.origin.pushurl"]);
      expect(await look()).toBe(git(dir, ["rev-parse", "main"]));
    });

    // Where origin is named in a file this repository's own configuration only
    // includes, nothing in its folder tells that the name came or went.
    it("reads the branch again when a configuration file elsewhere names origin or stops to", async () => {
      const shared = join(isolated(), "shared-config");
      const { dir, look } = await looked((clone) => {
        const url = git(clone, ["remote", "get-url", "origin"]);
        git(clone, ["update-ref", "refs/remotes/origin/main", "refs/remotes/origin/next"]);
        git(clone, ["config", "--remove-section", "remote.origin"]);
        git(clone, ["config", "include.path", shared]);
        git(clone, ["config", "--file", shared, "remote.origin.url", url]);
      });
      for (let times = 0; times < 2; times += 1) {
        expect(await look()).toBe(git(dir, ["rev-parse", "origin/next"]));
        git(dir, ["config", "--file", shared, "--rename-section", "remote.origin", "remote.other"]);
        expect([await look(), await look()]).toEqual(
          Array(2).fill(git(dir, ["rev-parse", "main"])),
        );
        git(dir, ["config", "--file", shared, "--rename-section", "remote.other", "remote.origin"]);
      }
    });

    // The same for whether git reads the commits that replace others.
    it("asks git every time beside a replaced commit", async () => {
      const shared = join(isolated(), "shared-config");
      const { dir, look } = await looked((clone) => {
        commitHere(clone);
        git(clone, ["update-ref", "refs/remotes/origin/main", "refs/remotes/origin/next"]);
        git(clone, ["config", "include.path", shared]);
        git(clone, ["config", "--file", shared, "core.useReplaceRefs", "false"]);
        git(clone, ["replace", "--graft", "main", "origin/next"]);
      });
      expect(await look()).toBe(git(dir, ["rev-parse", "origin/main"]));
      git(dir, ["config", "--file", shared, "core.useReplaceRefs", "true"]);
      expect(await look()).toBe(git(dir, ["rev-parse", "main"]));
    });

    it.each<[string, (dir: string) => void]>([
      [
        "the branch here is behind origin's, which the repository itself names",
        (dir) => git(dir, ["update-ref", "refs/remotes/origin/main", "refs/remotes/origin/next"]),
      ],
      [
        "only origin has the branch",
        (dir) => {
          git(dir, ["checkout", "-q", "--detach"]);
          git(dir, ["branch", "-q", "-D", "main"]);
        },
      ],
      ["there is no origin", (dir) => git(dir, ["remote", "remove", "origin"])],
    ])("starts no git while %s", async (_, before) => {
      const { look } = await looked(before);
      const started = join(isolated(), "git-starts");
      vi.stubEnv("GIT_TRACE2_EVENT", started);
      await look();
      expect(existsSync(started)).toBe(false);
    });

    it("asks git for every other read, however little changed", async () => {
      const { dir, service } = await looked();
      const started = join(isolated(), "git-starts");
      vi.stubEnv("GIT_TRACE2_EVENT", started);
      await service.projectFilesHead(dir, false);
      expect(existsSync(started)).toBe(true);
    });

    it("reads a branch that stands for another one every time", async () => {
      const { dir, look } = await looked();
      git(dir, ["branch", "trunk", "main"]);
      git(dir, ["symbolic-ref", "refs/heads/main", "refs/heads/trunk"]);
      for (let times = 0; times < 2; times += 1) await look();
      git(dir, ["commit", "-q", "--allow-empty", "-m", "on trunk"]);
      expect(await look()).toBe(git(dir, ["rev-parse", "trunk"]));
    });
  });

  // Work merged into the working branch has landed: the done-close fact and
  // a worktree's removal read it as merged, not as work to keep.
  it("counts a commit on staging as landed only while staging is the working branch", async () => {
    const dir = isolated();
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "main"]);
    git(dir, ["checkout", "-q", "-b", "staging"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "staged work"]);
    const staged = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "main"]);
    const at = (name: string | undefined) =>
      new WorkspaceService({} as never, { pool: false, workingBranch: () => name });
    expect(await at("staging").commitOnMain(dir, staged)).toBe(true);
    expect(await at(undefined).commitOnMain(dir, staged)).toBe(false);
  });

  // The captain's choice on the review of a project's working branch: a
  // review measures the change from where it meets the working branch.
  it("measures a review from staging while staging is the working branch", async () => {
    const dir = isolated();
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "main"]);
    git(dir, ["checkout", "-q", "-b", "staging"]);
    writeFileSync(join(dir, "STAGING.md"), "staging\n");
    git(dir, ["add", "STAGING.md"]);
    git(dir, ["commit", "-q", "-m", "teammate's staged work"]);
    const staging = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "-b", "fm/task-1"]);
    writeFileSync(join(dir, "FOOTER.md"), "footer\n");
    git(dir, ["add", "FOOTER.md"]);
    git(dir, ["commit", "-q", "-m", "the task's work"]);
    const head = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "main"]);
    const at = (name: string | undefined) =>
      new WorkspaceService({} as never, { pool: false, workingBranch: () => name });
    expect(await at("staging").reviewChangedFiles(dir, head)).toEqual(["FOOTER.md"]);
    expect(await at("staging").changeLines(dir, head)).toMatchObject({
      base: staging,
      added: 1,
      deleted: 0,
    });
    expect(await at(undefined).reviewChangedFiles(dir, head)).toEqual(["FOOTER.md", "STAGING.md"]);
    expect(await at("staging").reviewChangeReading(dir, head, undefined, [], false)).not.toBe(
      await at(undefined).reviewChangeReading(dir, head, undefined, [], false),
    );
  });

  it("uses the last-seen commit when a fetch of a branch already seen fails", async () => {
    const origin = isolated();
    git(origin, ["init", "-q", "--bare", "-b", "main"]);
    const dir = isolated();
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "main"]);
    git(dir, ["remote", "add", "origin", origin]);
    git(dir, ["push", "-q", "origin", "main"]);
    git(dir, ["checkout", "-q", "-b", "staging"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "staging"]);
    const staging = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["push", "-q", "origin", "staging"]);
    git(origin, ["branch", "-D", "staging"]);
    const service = new WorkspaceService({} as never, {
      pool: false,
      workingBranch: () => "staging",
    });
    const base = await service.dispatchBase(dir);
    expect(base.sha).toBe(staging);
    expect(base.fetch).toBe("failed");
    expect(base.fetchError).toBeTruthy();
    expect(base.ref).toBe("origin/staging");
  });
});
