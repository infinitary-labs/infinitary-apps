/**
 * GitHub's rule that a push writing workflow files needs the workflow
 * scope, named at the delivery path with the sign-in way carried: the pure
 * readings and the joint decision over real git versions (docs/forge.md,
 * "The app's own sign-in").
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  namedWithoutWorkflowScope,
  workflowFilesOfDiff,
  workflowScopeRefusal,
} from "./workflowScope";

// Integration budget (docs/test-cohorts.md): real git in a scratch repository, the slowest
// test took 0.6 s on the Mac, five times that rounded up.
vi.setConfig({ testTimeout: 3_500 });

/** A scratch project on `main` with one commit, and helpers over it. */
function project() {
  const dir = scratchDir("infinitary-workflow-scope-");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  git("init", "--quiet", "-b", "main", ".");
  writeFileSync(join(dir, "meter.ts"), "export const meter = 1;\n");
  git("add", "meter.ts");
  git("commit", "--quiet", "-m", "chore: start");
  /** One commit holding these files on the current branch. */
  const commit = (files: Record<string, string>, message: string) => {
    for (const [path, text] of Object.entries(files)) {
      const full = join(dir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
      git("add", "--", path);
    }
    git("commit", "--quiet", "-m", message);
  };
  return { dir, git, commit };
}

const NO_WORKFLOW = ["repo", "read:org"];
const WITH_WORKFLOW = ["repo", "workflow", "read:org"];

describe("the workflow-file readings", () => {
  it("keeps only the workflow YAML files of a changed-file listing", () => {
    expect(
      workflowFilesOfDiff(
        [
          ".github/workflows/ci.yml",
          ".github/workflows/release.yaml",
          ".github/workflows/nested/deep.yml",
          ".github/ISSUE_TEMPLATE.yml",
          "src/.github/workflows/inside.ts",
          "meter.ts",
        ].join("\n"),
      ),
    ).toEqual([".github/workflows/ci.yml", ".github/workflows/release.yaml"]);
  });

  it("reads a missing scope only where GitHub named scopes and left it out", () => {
    expect(namedWithoutWorkflowScope(NO_WORKFLOW)).toBe(true);
    expect(namedWithoutWorkflowScope(WITH_WORKFLOW)).toBe(false);
    expect(namedWithoutWorkflowScope(undefined)).toBe(false);
    expect(namedWithoutWorkflowScope([])).toBe(false);
  });
});

describe("naming a push GitHub will refuse for the workflow scope", () => {
  it("names the cause, the files and the sign-in way when the scope is missing", async () => {
    const { dir, git, commit } = project();
    git("checkout", "--quiet", "-b", "fm/task-ab12cd34");
    const base = git("merge-base", "HEAD", "main");
    commit(
      {
        ".github/workflows/ci.yml": "name: check\non: push\n",
        "meter.ts": "export const m = 2;\n",
      },
      "ci: wire the check",
    );
    const head = git("rev-parse", "HEAD");
    const words = await workflowScopeRefusal({
      kind: "github",
      host: "github.com",
      place: "GitHub",
      head,
      base,
      pushed: undefined,
      dirs: [dir],
      signInScopes: () => NO_WORKFLOW,
    });
    expect(words).toContain("workflow scope");
    expect(words).toContain(".github/workflows/ci.yml");
    expect(words).toContain("After revoking on GitHub, sign in again");
    expect(words).toContain("signing in again adds nothing");
    if (!words) throw new Error("the joint decision is silent where both facts say refused");
    const json = JSON.parse(
      words.slice(words.indexOf("```json") + "```json".length, words.lastIndexOf("```")),
    );
    expect(json).toMatchObject({
      refused: "sign-in-scope",
      host: "github.com",
      scope: "workflow",
      ways: [
        {
          label: "After revoking on GitHub, sign in again",
          effect: { kind: "open", target: "projects", signIn: "github.com" },
        },
      ],
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it("says nothing where the sign-in holds the scope, named none, or no workflow file changes", async () => {
    const { dir, git, commit } = project();
    git("checkout", "--quiet", "-b", "fm/task-ab12cd34");
    const base = git("merge-base", "HEAD", "main");
    commit({ "meter.ts": "export const m = 2;\n" }, "fix: read the meter");
    const head = git("rev-parse", "HEAD");
    const input = {
      kind: "github",
      host: "github.com",
      place: "GitHub",
      head,
      base,
      pushed: undefined,
      dirs: [dir],
    };
    expect(
      await workflowScopeRefusal({ ...input, signInScopes: () => WITH_WORKFLOW }),
    ).toBeUndefined();
    expect(await workflowScopeRefusal({ ...input, signInScopes: () => undefined })).toBeUndefined();
    expect(
      await workflowScopeRefusal({ ...input, signInScopes: () => NO_WORKFLOW }),
    ).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it("checks only the delta the host does not hold yet", async () => {
    const { dir, git, commit } = project();
    git("checkout", "--quiet", "-b", "fm/task-ab12cd34");
    const base = git("merge-base", "HEAD", "main");
    commit({ ".github/workflows/ci.yml": "name: check\non: push\n" }, "ci: wire the check");
    const pushed = git("rev-parse", "HEAD");
    commit({ "meter.ts": "export const m = 2;\n" }, "fix: read the meter");
    const head = git("rev-parse", "HEAD");
    const whole = await workflowScopeRefusal({
      kind: "github",
      host: "github.com",
      place: "GitHub",
      head,
      base,
      pushed: undefined,
      dirs: [dir],
      signInScopes: () => NO_WORKFLOW,
    });
    expect(whole).toContain(".github/workflows/ci.yml");
    const delta = await workflowScopeRefusal({
      kind: "github",
      host: "github.com",
      place: "GitHub",
      head,
      base,
      pushed,
      dirs: [dir],
      signInScopes: () => NO_WORKFLOW,
    });
    expect(delta).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it("says nothing where the version only deletes workflow files", async () => {
    const { dir, git, commit } = project();
    git("checkout", "--quiet", "-b", "fm/task-ab12cd34");
    commit({ ".github/workflows/ci.yml": "name: check\non: push\n" }, "ci: wire the check");
    const base = git("rev-parse", "HEAD");
    rmSync(join(dir, ".github", "workflows", "ci.yml"));
    git("add", "--", ".github/workflows/ci.yml");
    git("commit", "--quiet", "-m", "ci: retire the check");
    const head = git("rev-parse", "HEAD");
    expect(
      await workflowScopeRefusal({
        kind: "github",
        host: "github.com",
        place: "GitHub",
        head,
        base,
        pushed: undefined,
        dirs: [dir],
        signInScopes: () => NO_WORKFLOW,
      }),
    ).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it("says nothing where the versions cannot be read or the host is not GitHub", async () => {
    const { dir, git, commit } = project();
    git("checkout", "--quiet", "-b", "fm/task-ab12cd34");
    const base = git("merge-base", "HEAD", "main");
    commit({ ".github/workflows/ci.yml": "name: check\non: push\n" }, "ci: wire the check");
    const head = git("rev-parse", "HEAD");
    const input = {
      kind: "github",
      host: "github.com",
      place: "GitHub",
      head,
      base,
      pushed: undefined,
      signInScopes: () => NO_WORKFLOW,
    };
    expect(
      await workflowScopeRefusal({
        ...input,
        dirs: [join(dir, "gone"), scratchDir("infinitary-unrelated-")],
      }),
    ).toBeUndefined();
    expect(
      await workflowScopeRefusal({
        ...input,
        host: "git.example.com",
        kind: "gitlab",
        dirs: [dir],
      }),
    ).toBeUndefined();
    expect(
      await workflowScopeRefusal({
        ...input,
        head: "0000000000000000000000000000000000000000",
        dirs: [dir],
      }),
    ).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });
});
