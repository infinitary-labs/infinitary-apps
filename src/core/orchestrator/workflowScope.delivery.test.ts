/**
 * The delivery path naming, before the crewmate is told to push, that
 * GitHub will refuse this push for the missing workflow scope (BUA-41's
 * night): show_merge_card stops at the push with the cause and the one
 * way out as a typed way, and open_change says it when the host refuses
 * for the branch that could never be pushed. Where the sign-in holds the
 * scope, or names none, both keep their earlier words.
 *
 * Real git: the task's project folder is the working copy, its versions
 * are real commits; the host is the FakeForge stand-in.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentation } from "@shared/changePresentation";
import { describe, expect, it, vi } from "vitest";
import { type FakeForge, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import { storyFixture } from "../../../tests/helpers/savedStory";
import { ForgeError } from "../forge";

// Integration budget (docs/test-cohorts.md): real git in the task's project folder, the
// slowest test took 0.6 s on the Mac, five times that rounded up.
vi.setConfig({ testTimeout: 3_500 });

const NO_WORKFLOW = ["repo", "read:org"];
const WITH_WORKFLOW = ["repo", "workflow", "read:org"];

/** The task in a real git project whose branch commits a workflow file and nothing is pushed. */
async function unpushed(scopes: () => string[] | undefined) {
  const at = setup({ signInScopes: scopes });
  const { repo } = await at.repos.setup({ kind: "init", name: "meter" });
  at.repos.configure(repo.id, {
    delivery: "direct-pr",
    origin: "https://github.com/x/y.git",
  });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", repo.path, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  git("checkout", "--quiet", "-b", "fm/task-ab12cd34");
  const base = git("merge-base", "HEAD", "main");
  const work = join(repo.path, ".github", "workflows");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "ci.yml"), "name: check\non: push\n");
  writeFileSync(join(repo.path, "meter.ts"), "export const meter = 2;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "fix: read the meter in CI");
  const head = git("rev-parse", "HEAD");
  insertTask(at.tasks, { repoId: repo.id, repoDir: repo.path, worktreeDir: repo.path });
  at.readHead.mockResolvedValue(head);
  const story: ChangePresentation = { ...storyFixture(), base, head };
  at.tasks.delivery.updateChangePresentation("ab12cd34", () => ({
    revisions: [story],
    receipts: [],
  }));
  // The host holds no branch at all: the push never got through.
  const forge = at.forge as FakeForge & { branchHead?: () => Promise<string> };
  Object.assign(forge, {
    branchHead: async () => {
      throw new ForgeError("not-found", "no such branch");
    },
  });
  return { at, forge, git, base, head, repo };
}

describe("show_merge_card at a push GitHub will refuse", () => {
  it("names the missing workflow scope, the files and the sign-in way in place of the push hint", async () => {
    const { at, head, repo } = await unpushed(() => NO_WORKFLOW);
    try {
      const walk = await at.service.mergeCard.walk("ab12cd34");
      expect(walk.stop?.step).toBe("push");
      expect(walk.stop?.by).toBe("captain");
      expect(walk.stop?.missing).toContain("workflow scope");
      expect(walk.stop?.missing).toContain(".github/workflows/ci.yml");
      expect(walk.stop?.missing).toContain("After revoking on GitHub, sign in again");
      if (!walk.stop) throw new Error("the walk stopped where it should name the refusal");
      const json = JSON.parse(
        walk.stop.missing.slice(
          walk.stop.missing.indexOf("```json") + "```json".length,
          walk.stop.missing.lastIndexOf("```"),
        ),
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
      expect(head).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      rmSync(repo.path, { recursive: true, force: true });
    }
  });

  it("keeps the plain push hint where the sign-in holds the scope", async () => {
    const { at, repo } = await unpushed(() => WITH_WORKFLOW);
    try {
      const walk = await at.service.mergeCard.walk("ab12cd34");
      expect(walk.stop?.step).toBe("push");
      expect(walk.stop?.by).toBe("crewmate");
      expect(walk.stop?.missing).toBe(
        "fm/task-ab12cd34 is not pushed where the project lives. Push it (git push).",
      );
    } finally {
      rmSync(repo.path, { recursive: true, force: true });
    }
  });
});

describe("open_change when the host refuses for the branch that could not be pushed", () => {
  it("names the missing workflow scope instead of only the push hint", async () => {
    const { at, forge, repo } = await unpushed(() => NO_WORKFLOW);
    try {
      forge.change = null;
      forge.fail.openChange = new ForgeError("refused", "Head sha does not exist");
      const said = await at.service.publication.open("ab12cd34", {
        title: "fix: read the meter in CI",
        body: "Wires the check.",
      });
      expect(said).toContain("workflow scope");
      expect(said).toContain(".github/workflows/ci.yml");
      expect(said).toContain("After revoking on GitHub, sign in again");
    } finally {
      rmSync(repo.path, { recursive: true, force: true });
    }
  });
});
