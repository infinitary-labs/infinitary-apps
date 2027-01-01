import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentationDraft, StagedChangePresentation } from "@shared/changePresentation";
import { describe, expect, it, vi } from "vitest";
import { encodePng } from "../../../tests/e2e/pictureFixtures";
import { FakeForge, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import { storyFixture } from "../../../tests/helpers/savedStory";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { stageChangePresentation } from "../pi/changePresentation";
import { seedProject } from "../workspace/seedProject";
import { followBase } from "./baseFollow";
import { admittedStack } from "./stackApproval";

// Integration cohort (docs/test-cohorts.md): real git, each case well under
// vitest's 5 s default, so the file sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// INF-6536's finding 2: a first story saved with a mistyped Before base held
// its change's merge card, since every later revision had to repeat it.
describe("a story's Before base is a commit its version starts from", () => {
  async function project() {
    const forge = Object.assign(new FakeForge(), {
      storyDestination: async () => storyFixture().destination,
    });
    const at = setup({ forge });
    const { repo } = await at.repos.setup({ kind: "init", name: "story-base" });
    insertTask(at.tasks, { repoId: repo.id, repoDir: repo.path, worktreeDir: repo.path });
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", repo.path, ...args])
        .toString()
        .trim();
    run("config", "user.email", "test@example.com");
    run("config", "user.name", "Test");
    const base = run("rev-parse", "HEAD");
    run("checkout", "-b", "fm/task-ab12cd34");
    writeFileSync(join(repo.path, "tracked.txt"), "The change\n");
    run("add", "tracked.txt");
    run("commit", "-m", "fix: make the change");
    const head = run("rev-parse", "HEAD");
    at.readHead.mockResolvedValue(head);
    // A full id written by hand from the short one: its first nine characters are right.
    const mistyped = `${base.slice(0, 9)}d4047fd3ac4bba3b5a73cc21b3e2e85`;
    const story = (from: string): StagedChangePresentation => {
      const { taskId, revision, destination, ...rest } = storyFixture();
      return { ...rest, title: "fix: make the change", base: from, head };
    };
    const prepare = (from: string) => at.service.publication.prepareStory("ab12cd34", story(from));
    const kept = () => at.tasks.delivery.changePresentation("ab12cd34", "fm/task-ab12cd34");
    return { at, run, base, head, mistyped, prepare, kept };
  }

  it("refuses a first story whose Before base is no commit, or one its version does not descend from", async () => {
    const { run, base, head, mistyped, prepare, kept } = await project();
    expect(mistyped).toHaveLength(40);
    expect(await prepare(mistyped)).toMatchObject({
      said: expect.stringContaining(`The Before base ${mistyped} is not a commit in this project.`),
    });
    run("checkout", "--orphan", "elsewhere");
    run("commit", "-m", "chore: an unrelated start");
    const unrelated = run("rev-parse", "HEAD");
    run("checkout", "fm/task-ab12cd34");
    expect(await prepare(unrelated)).toMatchObject({
      said: expect.stringContaining(
        `The committed version ${head} does not descend from the Before base ${unrelated}.`,
      ),
    });
    expect(kept()).toBeUndefined();
    expect(await prepare(base)).toMatchObject({ revision: 1 });
    expect(kept()?.revisions.at(-1)?.base).toBe(base);
  });

  it("accepts a corrected Before base when the saved one is no commit, and otherwise keeps the first", async () => {
    const { at, base, mistyped, prepare, kept } = await project();
    expect(await prepare(base)).toMatchObject({ revision: 1 });
    // The same story as a build without the lookup saved it, with the mistyped base.
    at.tasks.delivery.updateChangePresentation(
      "ab12cd34",
      (saved) => ({
        ...saved,
        revisions: (saved?.revisions ?? []).map((revision) => ({ ...revision, base: mistyped })),
        receipts: saved?.receipts ?? [],
      }),
      "fm/task-ab12cd34",
    );
    expect(await prepare(base)).toMatchObject({ revision: 2 });
    expect(kept()?.revisions.at(-1)).toMatchObject({ revision: 2, base });
    // Now the saved base is a real commit: a later revision keeps it.
    expect(await prepare(mistyped)).toMatchObject({
      said: expect.stringContaining(`Keep the original Before base ${base}`),
    });
    expect(kept()?.revisions.at(-1)).toMatchObject({ revision: 2, base });
  });
});

it("keeps historical evidence and admits only the unchanged patch on its repaired prerequisite", async () => {
  const destination = storyFixture().destination;
  const forge = Object.assign(new FakeForge(), { storyDestination: async () => destination });
  forge.change = null;
  const at = setup({ forge });
  const repo = seedProject(at.db, {
    id: "story-stack",
    name: "Stacked story",
    path: scratchDir("infinitary-stacked-story-"),
    origin: "https://github.com/example-studio/evidence-sample.git",
    delivery: "queue-pr",
  });
  const child = "ab12cd34";
  const branch = "fm/task-ab12cd34";
  const parent = "prerequisite";
  const parentBranch = "inf/prerequisite";
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", repo.path, ...args], { stdio: "pipe" })
      .toString()
      .trim();
  const commit = (file: string, bytes: string, title: string) => {
    writeFileSync(join(repo.path, file), bytes);
    run("add", file);
    run("commit", "-m", title);
    return run("rev-parse", "HEAD");
  };
  run("init", "--initial-branch=main");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test");
  const root = commit("readme.txt", "A project\n", "chore: start project");
  run("switch", "-c", parentBranch);
  const before = commit("parent.txt", "Prerequisite before repair\n", "feat: add prerequisite");
  run("switch", "-c", branch);
  const oldHead = commit("child.txt", "The child's work\n", "feat: add child");
  run("switch", "main");
  const onto = commit("upstream.txt", "Work under the prerequisite\n", "feat: advance main");
  run("switch", parentBranch);
  run("rebase", "main");
  const patchBase = run("rev-parse", "HEAD");
  run("switch", branch);
  run("rebase", "--onto", patchBase, before);
  const head = run("rev-parse", "HEAD");
  expect(run("diff", before, oldHead)).toBe(run("diff", patchBase, head));
  expect(run("diff", "--name-only", before, head)).toBe("child.txt\nupstream.txt");

  insertTask(at.tasks, { id: parent, repoId: repo.id, repoDir: repo.path, branch: parentBranch });
  insertTask(at.tasks, {
    repoId: repo.id,
    repoDir: repo.path,
    worktreeDir: repo.path,
    shape: { kind: "implement", built_on: { task: parent, branch: parentBranch, head: before } },
  });
  const approval = (approvedHead: string, approvedBranch: string) =>
    standingApproval({
      approvedHead,
      target: {
        repoId: repo.id,
        host: "github.com",
        owner: "example-studio",
        name: "evidence-sample",
        delivery: "queue-pr",
        method: "squash",
        branch: approvedBranch,
      },
    });
  seedDelivery(at.tasks, parent, {
    mergeAuthorization: {
      ...approval(before, parentBranch),
      lineage: [
        {
          fromHead: before,
          toHead: patchBase,
          newBase: onto,
          impact: "none",
          changedPaths: [],
          evidence: "Repaired prerequisite",
          validation: "Focused tests",
          generation: 1,
          at: 2,
        },
      ],
    },
  });
  writeFileSync(
    join(repo.path, "before.png"),
    encodePng(20, 20, () => [160, 60, 10]),
  );
  writeFileSync(
    join(repo.path, "after.png"),
    encodePng(20, 20, () => [10, 60, 160]),
  );
  const { noPicture: _noPicture, ...words } = storyFixture();
  const prepare = async (version: string, boundary?: string, file?: string) => {
    run("switch", "-C", branch, version);
    at.readHead.mockImplementation(async () => run("rev-parse", "HEAD"));
    const draft: ChangePresentationDraft = {
      title: "fix: keep the comparison",
      base: before,
      head: version,
      publishable: true,
      why: words.why,
      whatChanged: words.whatChanged,
      before: words.before,
      after: words.after,
      checked: [{ check: "Version", result: "Read the committed version." }],
      verification: [],
      risk: words.risk,
      requiredActions: [],
      unfinished: [],
      views: [
        {
          id: "change",
          caption: "The change",
          kind: "changed",
          before: [
            { path: "before.png", captureHead: before, alt: "Before the change", inspected: true },
          ],
          after: [
            {
              path: "after.png",
              captureHead: version,
              alt: "After the change",
              inspected: true,
              faults: [],
            },
          ],
        },
      ],
      ...(boundary ? { patchBase: boundary } : {}),
      ...(file ? { files: [{ path: file }] } : {}),
    };
    const media = { taskId: child, worktree: repo.path, dir: at.paths, protectedPlaces: [] };
    const staged = await stageChangePresentation(draft, media, undefined, media);
    return at.service.publication.prepareStory(child, staged);
  };
  const latest = () => at.tasks.delivery.changePresentation(child, branch)?.revisions.at(-1);
  expect(await prepare(oldHead)).toMatchObject({ revision: 1 });
  const first = latest();
  for (const [version, boundary] of [
    [head, root],
    [head, before],
    [head, "f".repeat(40)],
    [oldHead, patchBase],
  ] as const) {
    expect(await prepare(version, boundary)).not.toHaveProperty("revision");
    expect(latest()).toEqual(first);
  }
  await expect(prepare(head, patchBase, "upstream.txt")).rejects.toThrow(
    "the change does not touch upstream.txt",
  );
  expect(await prepare(head, patchBase, "child.txt")).toMatchObject({ revision: 2 });
  const last = latest();
  expect(last).toMatchObject({ base: before, head, files: [{ project: "child.txt", from: head }] });
  expect(last).not.toHaveProperty("patchBase");
  const keptBefore = (story: typeof first) => {
    const capture = story?.views[0]?.before[0];
    return {
      head: capture?.captureHead,
      digest: story?.assets.find((asset) => asset.id === capture?.asset)?.uploadSha256,
    };
  };
  expect(keptBefore(last)).toEqual(keptBefore(first));
  expect(keptBefore(last).head).toBe(before);
  expect(keptBefore(last).digest).toMatch(/^[0-9a-f]{64}$/);

  expect(await followBase(at.tasks, child, head, at.repos)).toBeUndefined();
  seedDelivery(at.tasks, child, { mergeAuthorization: approval(head, branch) });
  const admission = admittedStack(at.tasks, at.tasks.get(child), repo, branch, head, root);
  expect(admission?.base).toBe(patchBase);
  expect(run("diff", "--name-only", admission?.base as string, head)).toBe("child.txt");
});
