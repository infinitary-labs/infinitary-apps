import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentation } from "@shared/changePresentation";
import type { LiveValidation } from "@shared/liveValidation";
import type { MergeReview } from "@shared/mergeReview";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error scripts/careful-review-check.mjs is an untyped ESM script checked by tests/careful-review-check.test.ts
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import { insertDirectPrTask, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import {
  original,
  publishedStory,
  repaired,
  saved,
  storyFixture,
} from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import {
  type ForgeChange,
  ForgeWriteError,
  pipelineAttestationSection,
  presentationMarkdown,
} from "../forge";

// Integration cohort (docs/test-cohorts.md): real git at the run's own priority.
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

function livePassedProof(head: string): LiveValidation {
  const scenarios: LiveValidation["scenarios"] = [
    {
      id: "main-flow",
      source: "Task goal",
      importance: "required",
      action: "Drive the updated path.",
      expected: "Updated behavior holds.",
      adverse: "Legacy path stays guarded.",
      environment: "Local harness",
      signal: "Read-back matches.",
      boundary: "ChangePublication",
    },
    {
      id: "guard-flow",
      source: "Task goal",
      importance: "required",
      action: "Drive the adverse case.",
      expected: "Adverse case refuses.",
      adverse: "Invalid input rejected.",
      environment: "Local harness",
      signal: "Refusal returned.",
      boundary: "ChangePublication",
    },
  ];
  return {
    scenarioRevision: 1,
    scenarios,
    plans: [{ revision: 1, reason: "Follow-up verification plan.", scenarios, at: 1 }],
    runs: [
      {
        kind: "run",
        id: "run-1",
        head,
        scenarioRevision: 1,
        revision: 1,
        deviceId: null,
        at: 2,
        completion: "complete",
        verdict: "go",
        reason: "Both required scenarios passed live.",
        observations: [
          {
            scenario: "main-flow",
            result: "pass",
            live: true,
            actual: "Updated PR body and Careful record read back.",
            evidence: ["proof"],
            standIns: [],
            unproven: [],
            attempted: [],
          },
          {
            scenario: "guard-flow",
            result: "pass",
            live: true,
            actual: "Adverse case refused without writing.",
            evidence: ["proof"],
            standIns: [],
            unproven: [],
            attempted: [],
          },
        ],
        evidence: [
          {
            id: "proof",
            path: "proof.txt",
            description: "Live transcript",
            sha256: "a".repeat(64),
            bytes: 42,
            keptAt: 2,
          },
        ],
      },
    ],
    reviews: [
      {
        kind: "review",
        head,
        revision: 1,
        code: "clear",
        coverage: "complete",
        coverageReason: "All scenarios covered.",
        effects: [],
        omitted: [],
        verdict: "go",
        reason: "Proof accepted.",
        reviewer: "fixture-reviewer",
        scenarioRevision: 1,
        at: 3,
      },
    ],
    permissions: [],
  };
}

function v2Story(
  base: ChangePresentation,
  overrides: Partial<ChangePresentation> = {},
): ChangePresentation {
  return {
    ...base,
    version: 2,
    checked: [{ check: "Follow-up checks", result: "All checks passed." }],
    validationRows: [
      { id: "main-flow", scenario: "Main follow-up flow.", evidence: "Verified live." },
      { id: "guard-flow", scenario: "Adverse guard flow.", evidence: "Verified live." },
    ],
    ...overrides,
  };
}

async function closedTaskWithOpenPr(options?: {
  above?: string;
  below?: string;
  withOldAttestation?: boolean;
  closedStatus?: "done" | "dropped";
  checkedOutBranch?: string;
  checkedOutHead?: string;
  prTitle?: string;
}) {
  const closedBranch = "fm/task-ab12cd34";
  const followupId = "ff7f9938";
  const followupBranch = "fm/task-ff7f9938";
  const prTitle = options?.prTitle ?? "feat: share the story";
  const checkout = {
    branch: options?.checkedOutBranch ?? closedBranch,
    head: options?.checkedOutHead ?? repaired,
  };
  const at = await saved("github", async () => ({ ...checkout }));
  const closedTask = at.tasks.get("ab12cd34");
  if (!closedTask?.repoId) throw new Error("Fixture closed task has no project.");
  const repoId = closedTask.repoId;
  at.repos.configure(repoId, { origin: "https://github.com/x/y.git" });

  // Publish closed task's v2 story with optional old Careful attestation and surrounding text.
  const oldStory = v2Story(at.story, {
    taskId: "ab12cd34",
    title: prTitle,
    validationRows: undefined,
  });
  const baseRegion = presentationMarkdown(oldStory, new Map(), "passed");
  const oldRegion = options?.withOldAttestation
    ? `${baseRegion}\n\n${pipelineAttestationSection(original, { verdict: "go", live: 1, total: 1 })}`
    : baseRegion;
  const oldPublished = {
    ...publishedStory(oldStory, 23),
    region: oldRegion,
    title: prTitle,
  };
  at.tasks.delivery.updateChangePresentation("ab12cd34", () => ({
    branch: closedBranch,
    revisions: [oldStory],
    receipts: [],
    publication: oldPublished,
    published: oldPublished,
  }));
  const prBody = [options?.above, oldRegion, options?.below].filter(Boolean).join("\n\n");
  at.forge.change = {
    ...(at.forge.change as ForgeChange),
    number: 23,
    branch: closedBranch,
    title: prTitle,
    headSha: repaired,
    body: prBody,
  };
  at.forge.changeFor = async (branch: string) => {
    at.forge.calls.push(`changeFor ${branch}`);
    const change = at.forge.change;
    return change && change.branch === branch ? { ...change } : null;
  };
  at.forge.checksReadRecord = async () => false;

  // Close the original task.
  at.tasks.close("ab12cd34", {
    status: options?.closedStatus ?? "done",
    reason: options?.closedStatus === "dropped" ? "superseded" : "finished",
    actor: "firstmate",
  });

  // Create the follow-up task in the same project.
  insertTask(at.tasks, {
    id: followupId,
    branch: followupBranch,
    repoId,
    repoDir: closedTask.repoDir,
    worktreeDir: closedTask.worktreeDir,
    deviceId: "sleeping-work-computer",
  });
  at.bringBranchHome.mockResolvedValue("");
  at.readHead.mockResolvedValue(repaired);
  at.update.mockClear();

  return {
    ...at,
    closedId: "ab12cd34",
    closedBranch,
    followupId,
    followupBranch,
    oldRegion,
    prTitle,
    checkout,
  };
}

describe("follow-up task publishing onto an existing PR opened by a closed task", () => {
  it("prepares and publishes a story with Careful review record from a direct checkout of the closed task's branch", async () => {
    const at = await closedTaskWithOpenPr({
      above: "Closes #101\n\nData script: none",
      below: "Human footnote kept below.",
      withOldAttestation: true,
    });
    seedDelivery(at.tasks, at.followupId, {
      reviewVerdict: "pass",
      reviewSha: repaired,
      liveValidation: livePassedProof(repaired),
    });

    const followupStory = v2Story(at.story, {
      taskId: at.followupId,
      base: original,
      head: repaired,
      title: at.prTitle,
      why: ["Address maintainer review feedback."],
      whatChanged: ["Updated batch description formatting."],
    });
    const prepared = await at.service.publication.preparePresentation(at.followupId, followupStory);
    expect(prepared).toContain("Prepared presentation 1 ");
    expect(prepared).not.toContain("predates saved stories");

    const opened = await at.service.publication.open(at.followupId, {
      title: at.prTitle,
      presentation: 1,
      record: true,
    });
    expect(opened).toContain("pull request #23");
    expect(opened).not.toContain("does not use saved change stories");
    expect(at.update).toHaveBeenCalledOnce();

    const body = at.forge.change?.body ?? "";
    expect(body.startsWith("Closes #101\n\nData script: none\n\n## Why\n")).toBe(true);
    expect(body).toContain("Address maintainer review feedback");
    expect(body).not.toContain("Keep the approved explanation");
    expect(body.endsWith("\n\nHuman footnote kept below.")).toBe(true);
    expect(body).not.toContain(`"head_sha":"${original}"`);

    const verdict = readRecord(body, repaired);
    expect(verdict).toEqual({
      ok: true,
      live: { verdict: "go", live: 2, total: 2 },
    });

    const ledger = at.tasks.delivery.changePresentation(at.followupId, at.closedBranch);
    expect(ledger?.published?.number).toBe(23);
    expect(ledger?.published?.head).toBe(repaired);
    expect(ledger?.pipelineRecord).toBe(true);
    expect(at.tasks.get(at.followupId)?.delivery?.checkTarget).toMatchObject({
      branch: at.closedBranch,
      number: 23,
    });
  });

  it("carries a never-sent story prepared on the follow-up task's own branch onto the closed task's open PR with --record true", async () => {
    const at = await closedTaskWithOpenPr({
      above: "Closes #1463",
      withOldAttestation: true,
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
      closedStatus: "dropped",
    });
    seedDelivery(at.tasks, at.followupId, {
      reviewVerdict: "pass",
      reviewSha: repaired,
      liveValidation: livePassedProof(repaired),
    });

    const followupStory = v2Story(at.story, {
      taskId: at.followupId,
      base: original,
      head: repaired,
      title: at.prTitle,
      why: ["Carry prepared story from own branch."],
      whatChanged: ["Refreshed PR description and Careful attestation."],
    });
    const prepared = await at.service.publication.preparePresentation(at.followupId, followupStory);
    expect(prepared).toContain("Prepared presentation 1 ");
    expect(at.tasks.delivery.changePresentation(at.followupId, at.followupBranch)).toBeDefined();

    // Adverse: remote PR head differs from prepared story.head -> refuses and keeps ledger on own branch.
    at.forge.change = { ...(at.forge.change as ForgeChange), headSha: original };
    const mismatched = await at.service.publication.open(at.followupId, {
      branch: at.closedBranch,
      title: at.prTitle,
      presentation: 1,
      record: true,
    });
    expect(mismatched).toContain(`was prepared for ${at.followupBranch}`);
    expect(mismatched).toContain(`is at ${original}`);
    expect(at.update).not.toHaveBeenCalled();
    expect(at.tasks.delivery.changePresentation(at.followupId, at.closedBranch)).toBeUndefined();

    // Push catches up to repaired -> carryStory moves ledger and publishes with Careful record.
    at.forge.change = { ...(at.forge.change as ForgeChange), headSha: repaired };
    const opened = await at.service.publication.open(at.followupId, {
      branch: at.closedBranch,
      title: at.prTitle,
      presentation: 1,
      record: true,
    });
    expect(opened).toContain(
      `Story revision 1, prepared for ${at.followupBranch} at this version, now belongs to ${at.closedBranch}.`,
    );
    expect(at.update).toHaveBeenCalledOnce();
    expect(at.tasks.delivery.changePresentation(at.followupId, at.followupBranch)).toBeUndefined();
    expect(
      at.tasks.delivery.changePresentation(at.followupId, at.closedBranch)?.published?.number,
    ).toBe(23);

    const body = at.forge.change?.body ?? "";
    expect(body.startsWith("Closes #1463\n\n## Why\n")).toBe(true);
    expect(body).toContain("Carry prepared story from own branch");
    expect(body).not.toContain("Keep the approved explanation");
    expect(readRecord(body, repaired)).toEqual({
      ok: true,
      live: { verdict: "go", live: 2, total: 2 },
    });
  });

  it("validates the commit range in a real git repo when the closed task's local branch was pruned", async () => {
    const at = setup({ realRange: true });
    const { repo } = await at.repos.setup({ kind: "init", name: "pruned-branch-range" });
    at.repos.configure(repo.id, { delivery: "direct-pr" });
    const dir = repo.path;
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", dir, ...args])
        .toString()
        .trim();
    run("config", "user.email", "test@example.com");
    run("config", "user.name", "Test");
    run("config", "commit.gpgsign", "false");
    const baseHead = run("rev-parse", "HEAD");
    const defaultBranch = run("rev-parse", "--abbrev-ref", "HEAD");
    const closedBranch = "inf/closed-pr-branch";
    const followupBranch = "inf/followup-branch";
    run("checkout", "-b", followupBranch);
    writeFileSync(join(dir, "change.txt"), "follow-up fix\n");
    run("add", "change.txt");
    run("commit", "-m", "fix: follow-up change");
    const newHead = run("rev-parse", "HEAD");
    // Ensure closedBranch does NOT exist as a local ref in dir.
    expect(() => run("rev-parse", "--verify", closedBranch)).toThrow();

    const closedId = "c105ed01";
    const followupId = "f0110002";
    await insertDirectPrTask(at.tasks, at.repos, {
      id: closedId,
      branch: closedBranch,
      repoId: repo.id,
      repoDir: dir,
      worktreeDir: dir,
    });
    const baseStory = v2Story(storyFixture(), {
      taskId: closedId,
      base: baseHead,
      head: baseHead,
      title: "fix: follow-up change",
      validationRows: undefined,
    });
    const oldRegion = presentationMarkdown(baseStory, new Map(), "passed");
    const oldPublished = {
      ...publishedStory(baseStory, 77),
      region: oldRegion,
      title: baseStory.title,
    };
    at.tasks.delivery.updateChangePresentation(closedId, () => ({
      branch: closedBranch,
      revisions: [baseStory],
      receipts: [],
      publication: oldPublished,
      published: oldPublished,
    }));
    at.tasks.close(closedId, { status: "done", reason: "finished", actor: "firstmate" });

    insertTask(at.tasks, {
      id: followupId,
      branch: followupBranch,
      repoId: repo.id,
      repoDir: dir,
      worktreeDir: dir,
    });
    const update = vi.fn(async (_change: ForgeChange, body: string, title?: string) => {
      at.forge.change = {
        ...(at.forge.change as ForgeChange),
        body,
        ...(title === undefined ? {} : { title }),
      };
    });
    at.forge.change = {
      number: 77,
      url: "https://github.com/x/y/pull/77",
      branch: closedBranch,
      base: defaultBranch,
      title: baseStory.title,
      headSha: newHead,
      body: oldRegion,
    };
    Object.assign(at.forge, {
      defaultBranch: async () => defaultBranch,
      attachments: {
        destination: async () => baseStory.destination,
        upload: async () => {
          throw new Error("No upload expected");
        },
      },
      branchHead: async () => newHead,
      changeFor: async (branch: string) =>
        at.forge.change?.branch === branch ? { ...at.forge.change } : null,
      updateChangeBody: update,
    });

    const nextStory = v2Story(baseStory, {
      taskId: followupId,
      head: newHead,
      why: ["Update after closed task branch was pruned."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(followupId, nextStory)).toContain(
      "Prepared presentation 1 ",
    );
    const opened = await at.service.publication.open(followupId, {
      branch: closedBranch,
      title: baseStory.title,
      presentation: 1,
    });
    expect(opened).toContain("pull request #77");
    expect(update).toHaveBeenCalledOnce();
    expect(at.forge.change?.body).toContain("Update after closed task branch was pruned");
  });

  it("protects human edits inside the closed task's story region until exact recovery.replaceRegion is passed", async () => {
    const at = await closedTaskWithOpenPr({ above: "Closes #101" });
    const editedRegion = at.oldRegion.replace(
      "Keep the approved explanation",
      "Maintainer edited this explanation",
    );
    at.forge.change = {
      ...(at.forge.change as ForgeChange),
      body: `Closes #101\n\n${editedRegion}`,
    };

    const followupStory = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: at.prTitle,
      why: ["Replacement explanation."],
      validationRows: undefined,
    });
    expect(
      await at.service.publication.preparePresentation(at.followupId, followupStory),
    ).toContain("Prepared presentation 1 ");
    const refused = await at.service.publication.open(at.followupId, {
      title: at.prTitle,
      presentation: 1,
    });
    expect(refused).toContain("Someone edited the generated story");
    expect(refused).toContain("Maintainer edited this explanation");
    expect(at.update).not.toHaveBeenCalled();

    const recovered = await at.service.publication.open(at.followupId, {
      title: at.prTitle,
      presentation: 1,
      recovery: { replaceRegion: editedRegion },
    });
    expect(recovered).toContain("pull request #23");
    expect(at.update).toHaveBeenCalledOnce();
    expect(at.forge.change?.body?.startsWith("Closes #101\n\n## Why\n")).toBe(true);
    expect(at.forge.change?.body).toContain("Replacement explanation");
  });

  it("protects a human PR rename and allows renaming when the closed task's title is still on the PR", async () => {
    const at = await closedTaskWithOpenPr({ prTitle: "feat: original title" });
    // Simulate a human renaming the PR on GitHub.
    at.forge.change = { ...(at.forge.change as ForgeChange), title: "feat: renamed by maintainer" };
    const renamedStory = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: "feat: new follow-up title",
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(at.followupId, renamedStory)).toContain(
      "Prepared presentation 1 ",
    );
    const refused = await at.service.publication.open(at.followupId, {
      title: "feat: new follow-up title",
      presentation: 1,
    });
    expect(refused).toContain(
      'The app last left "feat: original title" there, so someone renamed it.',
    );
    expect(at.update).not.toHaveBeenCalled();

    // When the PR still carries the closed task's original title, the follow-up story can update it.
    at.forge.change = { ...(at.forge.change as ForgeChange), title: "feat: original title" };
    const opened = await at.service.publication.open(at.followupId, {
      title: "feat: new follow-up title",
      presentation: 1,
    });
    expect(opened).toContain('Its title now reads "feat: new follow-up title", the story\'s.');
    expect(at.forge.change?.title).toBe("feat: new follow-up title");
  });

  it("refuses adoption while another open or active task still owns the pull request's saved story", async () => {
    const at = await saved("github", async () => ({ branch: "fm/task-ab12cd34", head: repaired }));
    const owner = at.tasks.get("ab12cd34");
    if (!owner) throw new Error("Fixture owner task missing.");
    const followupId = "ff7f9938";
    insertTask(at.tasks, {
      id: followupId,
      branch: "fm/task-ff7f9938",
      repoId: owner.repoId,
      repoDir: owner.repoDir,
      worktreeDir: owner.worktreeDir,
      deviceId: "sleeping-work-computer",
    });
    at.bringBranchHome.mockResolvedValue("");
    at.readHead.mockResolvedValue(repaired);
    at.forge.change = { ...(at.forge.change as ForgeChange), headSha: repaired };

    const followupStory = v2Story(at.story, {
      taskId: followupId,
      head: repaired,
      title: at.forge.change.title ?? "feat: share the story",
      validationRows: undefined,
    });
    const prepRefused = await at.service.publication.preparePresentation(followupId, followupStory);
    expect(prepRefused).toContain("already has an active saved story");
    expect(prepRefused).not.toContain("predates saved stories");
    expect(at.tasks.delivery.changePresentation(followupId, "fm/task-ab12cd34")).toBeUndefined();

    const openRefused = await at.service.publication.open(followupId, {
      branch: "fm/task-ab12cd34",
      title: followupStory.title,
      body: "attempted overwrite",
    });
    expect(openRefused).toContain("already has an active saved story");
    expect(at.update).not.toHaveBeenCalled();
  });

  it("refuses raw body replacement on a closed task's saved-story PR and requires prepare_change", async () => {
    const at = await closedTaskWithOpenPr();
    const refused = await at.service.publication.open(at.followupId, {
      branch: at.closedBranch,
      title: at.prTitle,
      body: "raw replacement",
    });
    expect(refused).toContain("Prepare the current change story with prepare_change");
    expect(at.update).not.toHaveBeenCalled();
  });

  it("adopts the newest closed publisher in a chain of closed tasks and reconciles an uncertain first write", async () => {
    const at = await closedTaskWithOpenPr({ above: "Closes #101" });
    // First follow-up updates PR #23 and then closes.
    const secondStory = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: at.prTitle,
      why: ["Second task explanation."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(at.followupId, secondStory)).toContain(
      "Prepared presentation 1 ",
    );
    expect(
      await at.service.publication.open(at.followupId, { title: at.prTitle, presentation: 1 }),
    ).toContain("pull request #23");
    at.tasks.close(at.followupId, { status: "done", reason: "finished", actor: "firstmate" });

    // Third task updates PR #23; its first write fails with an uncertain outcome while PR #23 still
    // holds the second task's untouched story.
    const thirdId = "33333333";
    const closed = at.tasks.get(at.followupId);
    if (!closed) throw new Error("Fixture closed follow-up task missing.");
    insertTask(at.tasks, {
      id: thirdId,
      branch: "fm/task-33333333",
      repoId: closed.repoId,
      repoDir: closed.repoDir,
      worktreeDir: closed.worktreeDir,
      deviceId: "sleeping-work-computer",
    });
    const thirdStory = v2Story(at.story, {
      taskId: thirdId,
      head: repaired,
      title: at.prTitle,
      why: ["Third task explanation."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(thirdId, thirdStory)).toContain(
      "Prepared presentation 1 ",
    );

    const realUpdate = at.forge.updateChangeBody;
    if (!realUpdate) throw new Error("Fixture forge has no updateChangeBody.");
    let failOnce = true;
    at.forge.updateChangeBody = async (change, body, title) => {
      if (failOnce) {
        failOnce = false;
        throw new ForgeWriteError("uncertain", "transient", "connection reset while updating PR");
      }
      return realUpdate(change, body, title);
    };

    const uncertain = await at.service.publication.open(thirdId, {
      title: at.prTitle,
      presentation: 1,
    });
    expect(uncertain).toContain("connection reset while updating PR");

    // Reconcile sees the second task's untouched story still on GitHub and restores state cleanly.
    const restored = await at.service.publication.open(thirdId, {
      title: at.prTitle,
      presentation: 1,
    });
    expect(restored).toContain(
      "The last confirmed story is still on GitHub. Its state is restored",
    );
    expect(restored).not.toContain("Someone edited the generated story");

    // Deliberate retry now succeeds and replaces the second task's story in place.
    const retried = await at.service.publication.open(thirdId, {
      title: at.prTitle,
      presentation: 1,
    });
    expect(retried).toContain("pull request #23");
    expect(at.forge.change?.body?.startsWith("Closes #101\n\n## Why\n")).toBe(true);
    expect(at.forge.change?.body).toContain("Third task explanation");
    expect(at.forge.change?.body).not.toContain("Second task explanation");
  });

  it("lets show_merge_card walk publish onto a selected closed-task PR while still refusing a legacy PR", async () => {
    const at = await closedTaskWithOpenPr({ above: "Closes #101" });
    const review: MergeReview = {
      id: "mr23",
      kind: "github",
      host: "github.com",
      owner: "x",
      name: "y",
      number: 23,
      headSha: repaired,
      base: "main",
      branch: at.closedBranch,
      method: "squash",
      title: at.prTitle,
      at: 2,
    };
    seedDelivery(at.tasks, at.followupId, {
      mergeReviews: [review],
      checkTarget: review,
      prNumber: 23,
    });
    const followupStory = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: at.prTitle,
      why: ["Published through merge card walk."],
      validationRows: undefined,
    });
    const walk = await at.service.mergeCard.walk(at.followupId, followupStory);
    expect(walk.stop?.step).not.toBe("story");
    expect(walk.stop?.step).not.toBe("publish");
    expect(at.forge.change?.body).toContain("Published through merge card walk");

    // A genuinely legacy PR (no closed task published a saved story for it) still stops at story.
    const legacy = await saved("github", async () => ({
      branch: "fm/task-ab12cd34",
      head: repaired,
    }));
    const legacyRepoId = legacy.tasks.get("ab12cd34")?.repoId;
    if (!legacyRepoId) throw new Error("Legacy fixture has no project.");
    legacy.repos.configure(legacyRepoId, { origin: "https://github.com/x/y.git" });
    seedDelivery(legacy.tasks, "ab12cd34", {
      presentation: undefined,
      presentations: undefined,
      mergeReviews: [review],
      checkTarget: review,
      prNumber: 23,
    });
    legacy.forge.change = { ...(legacy.forge.change as ForgeChange), headSha: repaired };
    legacy.bringBranchHome.mockResolvedValue("");
    legacy.readHead.mockResolvedValue(repaired);
    vi.spyOn(legacy.service.publication, "presentationHead").mockResolvedValue(repaired);
    const legacyWalk = await legacy.service.mergeCard.walk("ab12cd34");
    expect(legacyWalk.stop).toMatchObject({ step: "story", by: "crewmate" });
    expect(legacyWalk.stop?.missing).toContain("predates saved stories");
  });

  it("uses indexed SQLite lookups (changes_handle and tasks_branch) without table scans", async () => {
    const at = await closedTaskWithOpenPr();
    const repoId = at.tasks.get(at.followupId)?.repoId;
    if (!repoId) throw new Error("Fixture follow-up task has no project.");
    const changesPlan = (
      at.db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT DISTINCT task_id FROM changes WHERE repo_id = ? AND handle_number = ? AND task_id IS NOT NULL",
        )
        .all(repoId, 23) as { detail: string }[]
    ).map((row) => row.detail);
    const branchPlan = (
      at.db
        .prepare("EXPLAIN QUERY PLAN SELECT id FROM tasks WHERE branch = ? AND repo_id IS ?")
        .all(at.closedBranch, repoId) as { detail: string }[]
    ).map((row) => row.detail);
    expect(changesPlan.join(" | ")).toContain("USING INDEX changes_handle");
    expect(changesPlan.join(" | ")).not.toMatch(/\bSCAN\b/);
    expect(branchPlan.join(" | ")).toContain("USING INDEX tasks_branch");
    expect(branchPlan.join(" | ")).not.toMatch(/\bSCAN\b/);
  });
});
