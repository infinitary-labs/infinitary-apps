import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentation } from "@shared/changePresentation";
import type { LiveValidation } from "@shared/liveValidation";
import type { MergeReview } from "@shared/mergeReview";
import { describe, expect, it, vi } from "vitest";
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import { insertDirectPrTask, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import {
  original,
  publishedStory,
  repaired,
  saved,
  storyFixture,
} from "../../../tests/helpers/savedStory";
import {
  planDetails,
  plannerFor,
  planStatement,
  unexplainedWalks,
} from "../../../tests/helpers/statementPlans";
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
            file: "proof.txt",
            description: "Live transcript",
            digest: "a".repeat(64),
            bytes: 42,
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
    ? `${baseRegion}\n\n${pipelineAttestationSection(original, {
        label: "Demonstrated",
        reason: "Passed live.",
        revision: 1,
        verdict: "go",
        live: 1,
        total: 1,
        rows: [],
      })}`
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

  it("reads contribution credit from the fallback commit when an upstream contribution carries onto a pruned closed branch", async () => {
    const at = setup({ realRange: true });
    const { repo } = await at.repos.setup({ kind: "init", name: "pruned-branch-contribution" });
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
    writeFileSync(join(dir, "change.txt"), "upstream contribution follow-up fix\n");
    run("add", "change.txt");
    run("commit", "-m", "fix: upstream contribution follow-up");
    const newHead = run("rev-parse", "HEAD");
    expect(() => run("rev-parse", "--verify", closedBranch)).toThrow();

    const closedId = "c105ed91";
    const followupId = "f0110092";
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
      title: "fix: upstream contribution follow-up",
      validationRows: undefined,
    });
    const oldRegion = presentationMarkdown(baseStory, new Map(), "passed");
    const oldPublished = {
      ...publishedStory(baseStory, 78),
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
    seedDelivery(at.tasks, followupId, {
      contribution: {
        upstream: { id: 1, fullName: "x/y", origin: "https://github.com/x/y.git" },
        fork: { id: 99, fullName: "contributor/y", origin: "https://github.com/contributor/y.git" },
        destination: "upstream",
      },
    });
    const update = vi.fn(async (_change: ForgeChange, body: string, title?: string) => {
      at.forge.change = {
        ...(at.forge.change as ForgeChange),
        body,
        ...(title === undefined ? {} : { title }),
      };
    });
    at.forge.change = {
      number: 78,
      url: "https://github.com/x/y/pull/78",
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
      why: ["Upstream contribution update after closed branch was pruned."],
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
    expect(opened).toContain("pull request #78");
    expect(update).toHaveBeenCalledOnce();
    expect(at.forge.change?.body).toContain(
      "Upstream contribution update after closed branch was pruned",
    );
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

  it("preserves prior story identity, written regions, and title across recovery.replaceRegion reconcile", async () => {
    const at = await closedTaskWithOpenPr({
      above: "Above note.",
      below: "Below note.",
      prTitle: "feat: original closed title",
    });
    const renamed = "feat: renamed after reconcile";
    const followupStory = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: renamed,
      why: ["Reconciled after a human edit."],
      validationRows: undefined,
    });
    expect(
      await at.service.publication.preparePresentation(at.followupId, followupStory),
    ).toContain("Prepared presentation 1 ");

    // First write fails with an uncertain outcome, leaving ledger.publication uncertain.
    at.update.mockRejectedValueOnce(
      new ForgeWriteError("uncertain", "transient", "Connection dropped after sending."),
    );
    await expect(
      at.service.publication.open(at.followupId, {
        title: renamed,
        presentation: 1,
      }),
    ).resolves.toContain("Connection dropped after sending.");

    // A person edits inside the closed task's story while keeping the surrounding notes.
    const editedRegion = at.oldRegion.replace(
      "Keep the approved explanation",
      "Keep the human-edited explanation",
    );
    expect(editedRegion).not.toBe(at.oldRegion);
    at.forge.change = {
      ...(at.forge.change as ForgeChange),
      body: ["Above note.", editedRegion, "Below note."].join("\n\n"),
    };

    // Single recovery.replaceRegion call reconciles, keeps prior.written and prior.title,
    // replaces only the edited region in place, preserves surrounding text, and renames the PR.
    const recovered = await at.service.publication.open(at.followupId, {
      title: renamed,
      presentation: 1,
      recovery: { replaceRegion: editedRegion },
    });
    expect(recovered).toContain("A pull request for fm/task-ab12cd34 is already open");
    expect(at.forge.change?.title).toBe(renamed);
    expect(at.forge.change?.body).toContain("Above note.");
    expect(at.forge.change?.body).toContain("Below note.");
    expect(at.forge.change?.body).toContain("Reconciled after a human edit");
    expect(at.forge.change?.body).not.toContain("human-edited explanation");
    expect(at.forge.change?.body?.match(/Reconciled after a human edit/g)).toHaveLength(1);

    // Whole-description recovery after reconcile lets ledger.reconciled.story (undefined) take
    // precedence over prior.storyAlone (true), preserving the person's prose instead of deleting it.
    const whole = await closedTaskWithOpenPr({ prTitle: "feat: story alone title" });
    const wholeStory = v2Story(whole.story, {
      taskId: whole.followupId,
      head: repaired,
      title: "feat: appended after rewrite",
      why: ["Appended below rewritten description."],
      validationRows: undefined,
    });
    await whole.service.publication.preparePresentation(whole.followupId, wholeStory);
    whole.update.mockRejectedValueOnce(
      new ForgeWriteError("uncertain", "transient", "Timed out during update."),
    );
    await whole.service.publication.open(whole.followupId, {
      title: "feat: appended after rewrite",
      presentation: 1,
    });
    const rewritten = "Completely rewritten description by a reviewer.";
    whole.forge.change = { ...(whole.forge.change as ForgeChange), body: rewritten };
    const appended = await whole.service.publication.open(whole.followupId, {
      title: "feat: appended after rewrite",
      presentation: 1,
      recovery: { replaceRegion: rewritten },
    });
    expect(appended).toContain("A pull request for fm/task-ab12cd34 is already open");
    expect(whole.forge.change?.body).toContain(rewritten);
    expect(whole.forge.change?.body).toContain("Appended below rewritten description");
    expect(whole.forge.change?.title).toBe("feat: appended after rewrite");
  });

  it("discovers other-branch story ledgers before selectOpened for active refusal and closed chains", async () => {
    const at = await closedTaskWithOpenPr({
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
    });
    const repoId = at.tasks.get(at.followupId)?.repoId as string;
    const repoDir = at.tasks.get(at.followupId)?.repoDir as string;
    const worktreeDir = at.tasks.get(at.followupId)?.worktreeDir as string;

    // Follow-up task B stays on its own branch (not closedBranch) and carries its story onto PR #23.
    const storyB = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: at.prTitle,
      why: ["Task B updating PR #23 from its own branch."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(at.followupId, storyB)).toContain(
      "Prepared presentation 1 ",
    );

    // 1. Uncertain write throws before selectOpened runs (no mergeReviews/checkTarget on B).
    at.update.mockRejectedValueOnce(
      new ForgeWriteError("uncertain", "transient", "Network drop before confirmation."),
    );
    const uncertainB = await at.service.publication.open(at.followupId, {
      branch: at.closedBranch,
      title: at.prTitle,
      presentation: 1,
    });
    expect(uncertainB).toContain("Network drop before confirmation.");
    expect(at.tasks.get(at.followupId)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(at.followupId)?.delivery?.mergeReviews).toBeUndefined();

    // Third task C must see live task B as the active owner and be refused.
    const thirdId = "cc33dd44";
    insertTask(at.tasks, {
      id: thirdId,
      branch: "fm/task-cc33dd44",
      repoId,
      repoDir,
      worktreeDir,
      deviceId: "sleeping-work-computer",
    });
    at.checkout.branch = at.closedBranch;
    const refusedActive = await at.service.publication.preparePresentation(
      thirdId,
      v2Story(at.story, {
        taskId: thirdId,
        head: repaired,
        title: at.prTitle,
        validationRows: undefined,
      }),
    );
    expect(refusedActive).toContain("already has an active saved story on task");

    // 2. Now simulate B confirming its story and then throwing PresentationAroundError
    //    (concurrent title rename on read-back) so selectOpened still never runs.
    const bBody = presentationMarkdown(storyB, new Map(), "pending");
    at.forge.change = {
      ...(at.forge.change as ForgeChange),
      body: bBody,
      title: "feat: concurrently renamed title",
    };
    // Reconcile the uncertain write on B (confirms published = storyB, number = 23).
    at.checkout.branch = at.followupBranch;
    const reconciledB = await at.service.publication.open(at.followupId, {
      branch: at.closedBranch,
      title: at.prTitle,
      presentation: 1,
    });
    expect(reconciledB).toContain("A pull request for fm/task-ab12cd34 is already open");

    // Verify a post-confirm PresentationAroundError path without selectOpened:
    const fourthId = "dd44ee55";
    insertTask(at.tasks, {
      id: fourthId,
      branch: "fm/task-dd44ee55",
      repoId,
      repoDir,
      worktreeDir,
      deviceId: "sleeping-work-computer",
    });
    at.tasks.close(at.followupId, { status: "done", reason: "finished", actor: "firstmate" });
    at.forge.change = {
      ...(at.forge.change as ForgeChange),
      title: at.prTitle,
    };
    const storyD = v2Story(at.story, {
      taskId: fourthId,
      head: repaired,
      title: at.prTitle,
      why: ["Task D confirmed before concurrent rename."],
      validationRows: undefined,
    });
    at.checkout.branch = "fm/task-dd44ee55";
    await at.service.publication.preparePresentation(fourthId, storyD);
    at.update.mockImplementationOnce(async (change, body) => {
      // Write succeeds with the new body, but a concurrent rename changes the title on read-back.
      at.forge.change = {
        ...change,
        body,
        title: "feat: human concurrent rename",
      };
    });
    const aroundErr = await at.service.publication.open(fourthId, {
      branch: at.closedBranch,
      title: at.prTitle,
      presentation: 1,
    });
    expect(aroundErr).toContain("someone may have renamed");
    // selectOpened did not run on task D, yet changes_handle must already index PR #23 for D.
    expect(at.tasks.get(fourthId)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(fourthId)?.delivery?.mergeReviews).toBeUndefined();

    // Close task D; task C must still discover closed task D via changes_handle (not stale task A/B).
    at.tasks.close(fourthId, { status: "done", reason: "finished", actor: "firstmate" });
    const candidates = at.tasks.delivery.storyCandidatesForPull(repoId, at.closedBranch, 23);
    expect(candidates.map((task) => task.id)).toContain(fourthId);

    at.checkout.branch = at.closedBranch;
    const storyC = v2Story(at.story, {
      taskId: thirdId,
      head: repaired,
      title: "feat: human concurrent rename",
      why: ["Task C following closed task D."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(thirdId, storyC)).toContain(
      "Prepared presentation 1 ",
    );
    const openedC = await at.service.publication.open(thirdId, {
      title: "feat: human concurrent rename",
      presentation: 1,
    });
    expect(openedC).toContain("A pull request for fm/task-ab12cd34 is already open");
    expect(at.forge.change?.body).toContain("Task C following closed task D");
    expect(at.forge.change?.body).not.toContain("Task D confirmed before concurrent rename");
  });

  it("carries a story from a placed computer onto an open PR whose closed branch was pruned", async () => {
    const checkout = { branch: "fm/task-ff7f9938", head: "" };
    const bringBranchHome = vi.fn(
      async (_taskId: string, _strict?: boolean, branch?: string): Promise<string> => {
        if (branch === "fm/task-ab12cd34") {
          throw new Error("Branch fm/task-ab12cd34 does not exist on work-computer.");
        }
        return "";
      },
    );
    const at = setup({
      realRange: true,
      bringBranchHome,
      checkedOut: async () => ({ ...checkout }),
    });
    const { repo } = await at.repos.setup({ kind: "init", name: "placed-pruned-branch" });
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", repo.path, ...args])
        .toString()
        .trim();
    run("config", "user.email", "test@example.com");
    run("config", "user.name", "Test");
    run("config", "commit.gpgsign", "false");
    const baseHead = run("rev-parse", "HEAD");
    const defaultBranch = run("rev-parse", "--abbrev-ref", "HEAD");
    run("checkout", "-b", "fm/task-ab12cd34");
    writeFileSync(join(repo.path, "a.txt"), "closed task work\n");
    run("add", "a.txt");
    run("commit", "-m", "feat: closed task commit");
    const closedHead = run("rev-parse", "HEAD");
    run("checkout", "-b", "fm/task-ff7f9938");
    writeFileSync(join(repo.path, "b.txt"), "follow-up commit\n");
    run("add", "b.txt");
    run("commit", "-m", "feat: follow-up commit");
    const followupHead = run("rev-parse", "HEAD");
    // Prune the closed task's local branch after close.
    run("branch", "-D", "fm/task-ab12cd34");
    checkout.head = followupHead;

    at.repos.configure(repo.id, {
      delivery: "direct-pr",
    });
    insertTask(at.tasks, {
      id: "ab12cd34",
      branch: "fm/task-ab12cd34",
      repoId: repo.id,
      repoDir: repo.path,
      worktreeDir: repo.path,
    });
    const oldStory = v2Story(storyFixture(), {
      taskId: "ab12cd34",
      base: baseHead,
      head: closedHead,
      title: "feat: placed carry",
      validationRows: undefined,
    });
    const oldRegion = presentationMarkdown(oldStory, new Map(), "passed");
    const oldPublished = {
      ...publishedStory(oldStory, 23),
      head: closedHead,
      region: oldRegion,
      title: "feat: placed carry",
    };
    at.tasks.delivery.updateChangePresentation("ab12cd34", () => ({
      branch: "fm/task-ab12cd34",
      revisions: [oldStory],
      receipts: [],
      publication: oldPublished,
      published: oldPublished,
    }));
    at.tasks.close("ab12cd34", { status: "done", reason: "finished", actor: "firstmate" });

    insertTask(at.tasks, {
      id: "ff7f9938",
      branch: "fm/task-ff7f9938",
      repoId: repo.id,
      repoDir: repo.path,
      worktreeDir: repo.path,
      deviceId: "work-computer",
    });

    at.forge.change = {
      branch: "fm/task-ab12cd34",
      number: 23,
      url: "https://github.com/x/y/pull/23",
      title: "feat: placed carry",
      body: oldRegion,
      headSha: followupHead,
      base: defaultBranch,
    };
    Object.assign(at.forge, {
      defaultBranch: async () => defaultBranch,
      branchHead: async () => followupHead,
      attachments: {
        destination: async () => oldStory.destination,
        upload: async () => {
          throw new Error("No upload expected");
        },
      },
      changeFor: async (branch: string) =>
        at.forge.change && at.forge.change.branch === branch ? { ...at.forge.change } : null,
      updateChangeBody: async (change: ForgeChange, body: string, title?: string) => {
        at.forge.change = { ...change, body, ...(title ? { title } : {}) };
      },
    });
    at.readHead.mockResolvedValue(followupHead);

    const followupStory = v2Story(storyFixture(), {
      taskId: "ff7f9938",
      base: baseHead,
      head: followupHead,
      title: "feat: placed carry",
      why: ["Carried from a placed computer onto a pruned branch PR."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation("ff7f9938", followupStory)).toContain(
      "Prepared presentation 1 ",
    );
    const opened = await at.service.publication.open("ff7f9938", {
      branch: "fm/task-ab12cd34",
      title: "feat: placed carry",
      presentation: 1,
    });
    expect(opened).toContain("A pull request for fm/task-ab12cd34 is already open");
    expect(at.forge.change?.body).toContain(
      "Carried from a placed computer onto a pruned branch PR",
    );
    expect(bringBranchHome).toHaveBeenCalledWith("ff7f9938", true, "fm/task-ab12cd34");
    expect(bringBranchHome).toHaveBeenCalledWith("ff7f9938", true);

    // Non-carry call (raw body) on a missing branch on a placed computer still fails.
    const failedNonCarry = await at.service.publication.open("ff7f9938", {
      branch: "fm/task-ab12cd34",
      title: "feat: placed carry",
      body: "Raw body without carry.",
    });
    expect(failedNonCarry).toContain("Branch fm/task-ab12cd34 does not exist on work-computer");
  });

  it("refuses raw body onto a second base when the branch already has a closed task's saved-story PR", async () => {
    const at = await closedTaskWithOpenPr();
    at.forge.changeFor = async (branch: string, which?: { base?: string; number?: number }) => {
      at.forge.calls.push(`changeFor ${branch} ${which?.base ?? ""}`);
      const change = at.forge.change;
      if (!change || change.branch !== branch) return null;
      if (which?.base && which.base !== (change.base ?? "main")) return null;
      return { ...change };
    };

    // Opening a second PR onto `release` with raw body must NOT treat PR #23 as beforeStories.
    const refused = await at.service.publication.open(at.followupId, {
      branch: at.closedBranch,
      base: "release",
      title: "feat: backport to release",
      body: "Raw body bypass attempt.",
    });
    expect(refused).toContain("Prepare the current change story with prepare_change");

    // Contrast: when the open PR on main is genuinely legacy (no closed task saved story),
    // opening onto another base with raw body stays allowed.
    const legacy = await saved("github", async () => ({
      branch: "fm/task-ab12cd34",
      head: repaired,
    }));
    const legacyRepoId = legacy.tasks.get("ab12cd34")?.repoId as string;
    legacy.repos.configure(legacyRepoId, { origin: "https://github.com/x/y.git" });
    seedDelivery(legacy.tasks, "ab12cd34", {
      presentation: undefined,
      presentations: undefined,
    });
    legacy.forge.change = {
      ...(legacy.forge.change as ForgeChange),
      number: 23,
      branch: "fm/task-ab12cd34",
      base: "main",
      headSha: repaired,
    };
    legacy.forge.changeFor = async (branch: string, which?: { base?: string }) => {
      const change = legacy.forge.change;
      if (!change || change.branch !== branch) return null;
      if (which?.base && which.base !== change.base) return null;
      return { ...change };
    };
    legacy.bringBranchHome.mockResolvedValue("");
    legacy.readHead.mockResolvedValue(repaired);
    const allowedLegacy = await legacy.service.publication.open("ab12cd34", {
      branch: "fm/task-ab12cd34",
      base: "release",
      title: "feat: legacy backport",
      body: "Legacy body onto release.",
    });
    expect(allowedLegacy).toContain("Opened pull request");
  });

  it("uses indexed SQLite lookups in storyCandidatesForPull without table scans", async () => {
    const at = setup();
    const { repo } = await at.repos.setup({ kind: "init", name: "index-check" });
    at.repos.configure(repo.id, { origin: "https://github.com/x/y.git", delivery: "direct-pr" });
    insertTask(at.tasks, {
      id: "ab12cd34",
      branch: "fm/task-ab12cd34",
      repoId: repo.id,
      repoDir: repo.path,
      worktreeDir: repo.path,
    });
    insertTask(at.tasks, {
      id: "ff7f9938",
      branch: "fm/task-ff7f9938",
      repoId: repo.id,
      repoDir: repo.path,
      worktreeDir: repo.path,
    });

    const captured: string[] = [];
    const originalPrepare = at.db.prepare.bind(at.db);
    at.db.prepare = ((source: string) => {
      captured.push(source);
      return originalPrepare(source);
    }) as typeof at.db.prepare;
    let candidates: ReturnType<typeof at.tasks.delivery.storyCandidatesForPull>;
    try {
      candidates = at.tasks.delivery.storyCandidatesForPull(repo.id, "fm/task-ab12cd34", 23);
    } finally {
      delete (at.db as Partial<Pick<typeof at.db, "prepare">>).prepare;
    }

    expect(candidates.map((task) => task.id)).toEqual(
      expect.arrayContaining(["ab12cd34", "ff7f9938"]),
    );
    expect(captured.length).toBeGreaterThanOrEqual(3);

    const planner = plannerFor(at.db);
    const planned = captured.flatMap((sql) => planStatement([planner], sql) ?? []);
    expect(unexplainedWalks(planned)).toEqual([]);

    const allDetails = captured.flatMap((sql) => planDetails(at.db, sql) ?? []).join(" | ");
    expect(allDetails).toContain("USING INDEX changes_handle");
    expect(allDetails).toContain("USING INDEX tasks_branch");
    expect(allDetails).toContain("USING INDEX tasks_status");
  });

  it("allows prior-story adoption and carry when an upstream contribution selects a fork PR, while keeping maintainer fork reviews guarded", async () => {
    const at = await closedTaskWithOpenPr({
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
    });
    const upstreamRoute = {
      upstream: { id: 1, fullName: "x/y", origin: "https://github.com/x/y.git" },
      fork: { id: 99, fullName: "contributor/y", origin: "https://github.com/contributor/y.git" },
      destination: "upstream" as const,
    };
    const selectedFork: MergeReview = {
      id: "mr-fork-selected",
      kind: "github",
      host: "github.com",
      owner: "x",
      name: "y",
      number: 99,
      headSha: repaired,
      base: "main",
      branch: "fm/task-other-fork",
      headRepo: "contributor/y",
      headRepoId: 99,
      method: "squash",
      title: "feat: selected upstream fork PR",
      at: 2,
    };
    const story = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: at.prTitle,
      why: ["Adopted prior story on an upstream contribution with a selected fork PR."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(at.followupId, story)).toContain(
      "Prepared presentation 1 ",
    );
    seedDelivery(at.tasks, at.followupId, {
      contribution: upstreamRoute,
      mergeReviews: [selectedFork],
      checkTarget: selectedFork,
    });
    // Placed computer with pruned closed branch: otherBranchHome fails for closedBranch,
    // exercising carryPath, prior, and carryStory together while isForkReview(selected) is true.
    at.bringBranchHome.mockImplementation(async (...args: unknown[]) => {
      const branch = typeof args[2] === "string" ? args[2] : undefined;
      if (branch === at.closedBranch) {
        throw new Error(`Branch ${at.closedBranch} does not exist on sleeping-work-computer.`);
      }
      return "";
    });

    const opened = await at.service.publication.open(at.followupId, {
      branch: at.closedBranch,
      title: at.prTitle,
      presentation: 1,
    });
    expect(opened).toContain("A pull request for fm/task-ab12cd34 is already open");
    expect(at.forge.change?.body).toContain(
      "Adopted prior story on an upstream contribution with a selected fork PR",
    );

    // Contrast: a maintainer fork review (no upstream contribution route) keeps carryPath,
    // prior, and carryStory guarded when isForkReview(selected) is true.
    const maintainer = await closedTaskWithOpenPr({
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
    });
    const maintainerStory = v2Story(maintainer.story, {
      taskId: maintainer.followupId,
      head: repaired,
      title: maintainer.prTitle,
      why: ["Should stay guarded on a maintainer fork review."],
      validationRows: undefined,
    });
    expect(
      await maintainer.service.publication.preparePresentation(
        maintainer.followupId,
        maintainerStory,
      ),
    ).toContain("Prepared presentation 1 ");
    seedDelivery(maintainer.tasks, maintainer.followupId, {
      mergeReviews: [selectedFork],
      checkTarget: selectedFork,
    });
    const refusedMaintainer = await maintainer.service.publication.open(maintainer.followupId, {
      branch: maintainer.closedBranch,
      title: maintainer.prTitle,
      presentation: 1,
    });
    expect(refusedMaintainer).toContain("does not use saved change stories");
  });
});
