import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import type { MergeWay } from "@shared/batches";
import { afterEach, expect, it } from "vitest";
import { GitHubForge } from "../src/core/forge/providers/github/githubForge";
import { hostEnv } from "../src/core/hostEnv";
import { GITHUB_STUB_KEY, type GitHubStub, startGitHubStub } from "./e2e/githubStub";
import { BUNDLED_NAMING } from "./helpers/namingRunbook";
import { scratchDir } from "./helpers/scratchDirs";

const RELEASE = "release/1.4";
const BACKPORT = "backport/meter-calibration";
const REVIEWED_BACKPORT = "review/backport-meter-calibration";
const TITLE = "fix(meter): correct the calibration";
const BODY = "The meter applies the calibration before displaying a reading.";
const FIX = "fix(meter): normalize the sensor reading";
const TEST = "test(meter): cover the low end of the scale";
const TRAILER = "Backport-of: sensor calibration correction";
const AUTHOR = "Riley Rivera <riley@example.test>";

let github: GitHubStub | undefined;
afterEach(async () => {
  await github?.close();
  github = undefined;
});

async function repository({ host = "github.com", conflict = false } = {}) {
  const root = scratchDir("github-history-");
  const bare = join(root, "upstream.git");
  const source = join(root, "source");
  const env = hostEnv({
    GIT_CONFIG_COUNT: undefined,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_AUTHOR_NAME: undefined,
    GIT_AUTHOR_EMAIL: undefined,
    GIT_COMMITTER_NAME: undefined,
    GIT_COMMITTER_EMAIL: undefined,
  });
  const runGit = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", `core.hooksPath=${devNull}`, ...args], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  runGit(root, "init", "--initial-branch=main", source);
  const git = (...args: string[]) => runGit(source, ...args);
  git("config", "user.name", "Release Fixture");
  git("config", "user.email", "release@example.test");
  const commit = (path: string, text: string, ...words: string[]) => {
    writeFileSync(join(source, path), `${text}\n`);
    git("add", "--", path);
    git("commit", ...words);
  };
  commit("calibration.cfg", "offset=0", "-m", "chore(meter): initialize calibration");
  git("branch", BACKPORT);
  git("switch", "-c", RELEASE);
  commit("release.txt", "1.4", "-m", "chore: start the 1.4 release branch");
  if (conflict) commit("calibration.cfg", "offset=5", "-m", "fix(meter): tune the release sensor");
  git("switch", BACKPORT);
  commit("calibration.cfg", "offset=2", "--author", AUTHOR, "-m", FIX, "-m", TRAILER);
  commit("calibration.test", "raw=0 offset=2 reading=2", "--author", AUTHOR, "-m", TEST);
  git("branch", REVIEWED_BACKPORT);
  runGit(root, "clone", "--bare", source, bare);
  const read = (...args: string[]) => runGit(bare, ...args);
  const before = {
    release: read("rev-parse", RELEASE),
    main: read("rev-parse", "main"),
    backport: read("rev-parse", BACKPORT),
  };
  const stub = await startGitHubStub({ host, gitRepository: bare });
  github = stub;
  const forge = new GitHubForge(
    { kind: "github", host, owner: "octo", name: "meterlab", dir: source },
    {
      token: async () => GITHUB_STUB_KEY,
      apiBaseUrl: host === "github.com" ? stub.url : `${stub.url}/api/v3`,
      namingRule: () => BUNDLED_NAMING,
    },
  );
  const open = async () => {
    const pull = await forge.openChange({
      branch: BACKPORT,
      base: RELEASE,
      title: TITLE,
      body: BODY,
    });
    if (!pull.number) throw new Error("GitHub did not number the pull request");
    return { ...pull, number: pull.number };
  };
  const rules = (id: number, name: string, methods: MergeWay[]) => [
    {
      id,
      name,
      bypass: "never",
      rules: [{ type: "pull_request", parameters: { allowed_merge_methods: methods } }],
    },
  ];
  stub.setRulesets(rules(35, "Main integration", ["squash"]));
  stub.setRulesets(rules(91, "Release backports", ["rebase", "merge"]), RELEASE);
  const pushCorrection = () => {
    commit("calibration.test", "raw=1 offset=2 reading=3", "-m", "test(meter): correct the sample");
    git("push", bare, BACKPORT);
    return git("rev-parse", BACKPORT);
  };
  return { stub, forge, open, read, before, pushCorrection };
}

// A numbered or branch-based pull read must agree with the original release target and its rules.
it("serves a release pull request and branch-specific rules through the real forge", async () => {
  const { stub, forge, open, before } = await repository();
  const opened = await open();
  expect(opened.base).toBe(RELEASE);
  expect(await forge.changeFor(BACKPORT)).toMatchObject({
    base: RELEASE,
    headSha: before.backport,
  });
  expect(await forge.pull(opened.number)).toMatchObject({
    base: RELEASE,
    headSha: before.backport,
  });
  stub.serveNumbered({
    number: 151,
    branch: REVIEWED_BACKPORT,
    base: RELEASE,
    headSha: before.backport,
    title: TITLE,
  });
  expect(await forge.pull(151)).toMatchObject({ base: RELEASE, headSha: before.backport });
  expect(await forge.branchRules(RELEASE)).toMatchObject([
    { name: "Release backports", mergeMethods: ["rebase", "merge"] },
  ]);
  stub.setBranchRulesFailure(RELEASE, 403);
  await expect(forge.branchRules(RELEASE)).rejects.toMatchObject({ failure: "permission" });
  expect(await forge.branchRules("main")).toMatchObject([
    { name: "Main integration", mergeMethods: ["squash"] },
  ]);
  stub.setBranchRulesFailure("main", 404);
  await expect(forge.branchRules("main")).rejects.toMatchObject({ failure: "not-found" });
});

// Replay each authored backport on its release target, independently of main's queue.
it("rebases both backports with provenance and returns the new release tip", async () => {
  const { stub, forge, open, read, before } = await repository();
  stub.setMergeQueue(true);
  const pull = await open();
  const merged = await forge.putIn(pull, before.backport, "rebase");
  const tip = read("rev-parse", RELEASE);
  expect(tip).not.toBe(before.backport);
  expect(merged).toEqual({ sha: tip });
  expect(await forge.pull(pull.number)).toMatchObject({ merged: true, mergedSha: tip });
  expect(read("rev-parse", `${RELEASE}~2`, "main", BACKPORT).split("\n")).toEqual([
    before.release,
    before.main,
    before.backport,
  ]);
  expect(
    read("log", "--reverse", "--format=%s%n%an <%ae>%n%b", `${before.release}..${RELEASE}`),
  ).toBe(`${FIX}\n${AUTHOR}\n${TRAILER}\n\n${TEST}\n${AUTHOR}`);
  expect(read("show", `${RELEASE}:calibration.cfg`)).toBe("offset=2");
  expect(read("show", `${RELEASE}:calibration.test`)).toBe("raw=0 offset=2 reading=2");
});

// Merge commits and squash merges must produce different ancestry, not just different labels.
it("creates a two-parent merge on the direct Enterprise endpoint", async () => {
  const { forge, open, read, before } = await repository({ host: "git.example.test" });
  const merged = await forge.putIn(await open(), before.backport, "merge");
  const [tip, ...parents] = read("rev-list", "--parents", "-1", RELEASE).split(" ");
  expect(merged).toEqual({ sha: tip });
  expect(parents).toEqual([before.release, before.backport]);
  expect(read("log", "-1", "--format=%B", RELEASE)).toBe(`${TITLE}\n\n${BODY}`);
});

// A request contrary to the release target's rules must not change its ref.
it("refuses a squash on a release target that allows only rebase or merge commits", async () => {
  const { forge, open, read, before } = await repository();
  await expect(forge.putIn(await open(), before.backport, "squash")).rejects.toThrow(
    `Merge method squash is not allowed on ${RELEASE}`,
  );
  expect(read("rev-parse", RELEASE)).toBe(before.release);
});

it("applies a permitted squash on main as a single commit", async () => {
  const { forge, read, before } = await repository();
  const main = await forge.openChange({ branch: BACKPORT, title: TITLE, body: BODY });
  const merged = await forge.putIn(main, before.backport, "squash");
  const [tip, ...parents] = read("rev-list", "--parents", "-1", "main").split(" ");
  expect(merged).toEqual({ sha: tip });
  expect(parents).toEqual([before.main]);
  expect(read("show", "main:calibration.cfg")).toBe("offset=2");
  expect(read("show", "main:calibration.test")).toBe("raw=0 offset=2 reading=2");
});

// A later push invalidates approval at the old head before Git can move the release ref.
it("refuses an outdated release merge after the source branch is pushed again", async () => {
  const { stub, forge, open, read, before, pushCorrection } = await repository();
  const approved = await open();
  const newer = pushCorrection();
  expect(await forge.pull(approved.number)).toMatchObject({ headSha: newer });
  await expect(forge.putIn(approved, before.backport, "rebase")).rejects.toThrow(
    "Head branch was modified",
  );
  expect(stub.merges()).toEqual([]);
  expect(read("rev-parse", RELEASE)).toBe(before.release);
});

// An actual Git conflict must not become a successful pull request or leave a scratch worktree.
it("refuses a conflicting rebase without mutating the release ref or leaving a worktree", async () => {
  const { stub, forge, open, read, before } = await repository({ conflict: true });
  const pull = await open();
  await expect(forge.putIn(pull, before.backport, "rebase")).rejects.toThrow(
    "Disposable Git could not apply the rebase merge",
  );
  expect(await forge.pull(pull.number)).toMatchObject({ state: "open", merged: false });
  expect(stub.merges()).toEqual([]);
  expect(read("rev-parse", RELEASE)).toBe(before.release);
  expect(
    read("worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree ")),
  ).toHaveLength(1);
});
