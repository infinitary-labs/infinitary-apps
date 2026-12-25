import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { OWN_FILES_CHECKS, pullRequestPaths, startsCheck } from "../scripts/own-files-checks.ts";
import { hostEnv } from "../src/core/hostEnv";
import { loadCi, loadYamlFile, workflowValue } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * INF-18127's daily development review, the approved part "three checks run
 * only for their own files" (docs/testing/own-files-checks.md): on a pushed branch, Linux Secrets, the shared card page and the docs
 * site start only when the branch's own files, from the change's base, are on
 * their lists; a rebase that brings main's files in starts none of them.
 */

const lists = new Map(
  OWN_FILES_CHECKS.map((check) => {
    const workflow = loadYamlFile(`.github/workflows/${check}.yml`) as {
      on: { pull_request: { paths: string[] } };
    };
    return [check, workflow.on.pull_request.paths];
  }),
);

/** A repository whose main holds each real list file, with a branch left from it. */
function repository() {
  const root = scratchDir("own-files-");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, env: hostEnv(), encoding: "utf8" }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = (...paths: string[]) => {
    for (const path of paths) write(path, `${path}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  for (const check of OWN_FILES_CHECKS) {
    const file = `.github/workflows/${check}.yml`;
    write(file, readFileSync(file, "utf8"));
  }
  commit("README.md");
  git("checkout", "-q", "-b", "inf/change");
  const started = () => {
    const base = git("merge-base", "main", "HEAD");
    return OWN_FILES_CHECKS.filter((check) => startsCheck(check, base, root));
  };
  return { root, git, commit, started };
}

// One file under each shape of pattern the lists use: a plain path, and `**`
// with a folder whose name starts with a dot.
const TOUCHED = {
  "linux-secrets": "src/core/secrets/store/vault.ts",
  "share-page": "tests/share-page/cards/decision.html",
  "docs-site": ".claude/skills/infinitary-design/assets/fonts/mono.woff2",
};

describe("which checks a pushed branch starts", () => {
  it("reads each list as the workflow's own YAML does", () => {
    for (const [check, paths] of lists) {
      const text = readFileSync(`.github/workflows/${check}.yml`, "utf8");
      expect(pullRequestPaths(text), check).toEqual(paths);
    }
  });

  it("starts none for a rebased branch whose own files are on no list", () => {
    const { git, commit, started } = repository();
    commit("docs/notes.md");
    git("checkout", "-q", "main");
    commit(...Object.values(TOUCHED), "src/shared/secrets.ts", "docs-site/package.json");
    git("checkout", "-q", "inf/change");
    git("rebase", "-q", "main");
    expect(started()).toEqual([]);
  });

  it.each(Object.entries(TOUCHED))("starts %s alone for its own file", (check, path) => {
    const { commit, started } = repository();
    commit(path);
    expect(started()).toEqual([check]);
  });

  it("counts every commit the branch adds, not only its newest", () => {
    const { commit, started } = repository();
    commit(TOUCHED["linux-secrets"]);
    commit("docs/notes.md");
    expect(started()).toEqual(["linux-secrets"]);
  });

  it("counts a file moved off a list", () => {
    const { git, commit, started } = repository();
    git("checkout", "-q", "main");
    commit("src/shared/secrets.ts");
    git("checkout", "-q", "-B", "inf/change");
    git("mv", "src/shared/secrets.ts", "moved.ts");
    git("commit", "-q", "-m", "move");
    expect(started()).toEqual(["linux-secrets"]);
  });

  it("starts every check when the change cannot be compared", () => {
    const { root } = repository();
    const unknown = "0123456789012345678901234567890123456789";
    expect(OWN_FILES_CHECKS.filter((check) => startsCheck(check, unknown, root))).toEqual(
      OWN_FILES_CHECKS,
    );
  });
});

describe("ci.yml's calls of the path-listed checks", () => {
  const { calls } = loadCi();
  const runs = (check: string, output: string, eventName = "push") =>
    workflowValue(calls[check]?.if ?? "false", {
      github: { event_name: eventName },
      needs: { "journeys-list": { outputs: { [check]: output } } },
    });

  it.each(OWN_FILES_CHECKS)("calls %s on a push unless its list was missed", (check) => {
    expect(calls[check]?.uses).toBe(`./.github/workflows/${check}.yml`);
    expect(calls[check]?.needs).toBe("journeys-list");
    expect(runs(check, "true")).toBe(true);
    // journeys-list failed before reading the list, so nothing is known.
    expect(runs(check, "")).toBe(true);
    expect(runs(check, "false")).toBe(false);
    // A pull request starts the workflow itself, by its own paths.
    expect(runs(check, "true", "pull_request")).toBe(false);
  });
});
