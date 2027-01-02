import { CONTRIBUTION_WORDS } from "@shared/contributions";
import { said, saidMark } from "@shared/i18n/said";
import { describe, expect, it, vi } from "vitest";
import {
  approvePrerequisitePublication,
  noSurfaceProof,
} from "../../../tests/helpers/liveValidation";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { storyFixture } from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type Forge, type ForgeChange, ForgeError } from "../forge";
import { git } from "../workspace/git";
import { DRAFT_OPEN_WORDS } from "./contributionDraft";
import { contributionStatusLine } from "./settleWords";
import { deriveWorkPosture } from "./workPosture";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The ask: a contribution task opens its upstream pull request from the fork
// as a draft when the person asks for one, and the app leaves it a draft.
describe("an upstream contribution asked for as a draft", () => {
  class DraftForge extends FakeForge {
    pull?: Forge["pull"];
    override async openChange(input: Parameters<FakeForge["openChange"]>[0]) {
      const change = await super.openChange(input);
      this.change = { ...change, body: input.body, draft: input.draft === true };
      return this.change;
    }
  }
  const route = {
    upstream: {
      id: 101,
      fullName: "examples/project",
      origin: "https://github.com/examples/project.git",
    },
    fork: {
      id: 102,
      fullName: "contributor/project",
      origin: "https://github.com/contributor/project.git",
    },
    destination: "upstream" as const,
  };
  const idleFacts = {
    threadAwaitingAuthor: false,
    decisionCardOpen: false,
    captainGateOwed: false,
    deliverable: false,
    jobsRunning: false,
    pendingSettle: false,
    timedWait: false,
    checksWatched: true,
    accountHeld: false,
    waitsOnUnstarted: false,
    turnRunning: false,
    liveJobs: false,
    clientJobs: undefined,
    observable: true,
    blocked: false,
  };
  async function contribution(opened: ForgeChange | null, routed = true) {
    const forge = new DraftForge();
    forge.change = opened;
    if (routed) {
      forge.opened = { ...forge.opened, url: "https://github.com/examples/project/pull/42" };
    }
    const harness = setup({ forge });
    await insertDirectPrTask(harness.tasks, harness.repos, {
      shape: { kind: "fix", rigor: "reviewed", rigor_ask: "reviewed" },
    });
    if (routed) {
      const task = harness.tasks.get("ab12cd34");
      if (task?.repoId) harness.repos.configure(task.repoId, { origin: route.upstream.origin });
      seedDelivery(harness.tasks, "ab12cd34", { contribution: route });
    }
    return { ...harness, forge };
  }
  const writes = (forge: FakeForge) =>
    forge.calls.filter((call) => /^(openChange|updateChangeBody|markReady)/.test(call));

  it("opens the contribution's new pull request as a draft and says the app keeps it one", async () => {
    const { forge, tasks, service } = await contribution(null);
    const answer = await service.publication.open("ab12cd34", {
      title: "fix: keep the prompt open",
      body: "The story.",
      draft: true,
    });
    expect(answer).toContain("Opened pull request #42");
    expect(answer).toContain(DRAFT_OPEN_WORDS.kept);
    expect(forge.drafts).toEqual([true]);
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toEqual(["fm/task-ab12cd34"]);
    expect(tasks.get("ab12cd34")?.delivery?.contributionState).toEqual({
      number: 42,
      state: "open",
      draft: true,
    });
  });

  it("sends nothing for a task that is no contribution, or onto a pull request already open and ready", async () => {
    const own = await contribution(null, false);
    expect(
      await own.service.publication.open("ab12cd34", { title: "fix: t", body: "b", draft: true }),
    ).toBe(DRAFT_OPEN_WORDS.contributionOnly);
    expect(writes(own.forge)).toEqual([]);

    const ready = await contribution({
      number: 23,
      url: "https://github.com/examples/project/pull/23",
      branch: "fm/task-ab12cd34",
      headSha: "feedbeef",
      title: "fix: t",
    });
    expect(
      await ready.service.publication.open("ab12cd34", { title: "fix: t", body: "b", draft: true }),
    ).toBe(DRAFT_OPEN_WORDS.alreadyReady("#23"));
    expect(writes(ready.forge)).toEqual([]);
  });

  it("saves askedDraft before opening so a lost answer still holds it in draft", async () => {
    const { forge, tasks, service, readHead } = await contribution(null);
    const story = storyFixture();
    Object.assign(forge, {
      attachments: {
        destination: async () => story.destination,
        upload: async () => {
          throw new Error("No upload expected");
        },
      },
      branchHead: async () => story.head,
    });
    forge.opened = { ...forge.opened, headSha: story.head };
    readHead.mockResolvedValue(story.head);
    tasks.delivery.updateChangePresentation("ab12cd34", () => ({
      revisions: [story],
      receipts: [],
    }));
    const opening = forge.openChange.bind(forge);
    forge.openChange = async (input) => {
      expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toEqual(["fm/task-ab12cd34"]);
      await opening(input);
      throw new ForgeError("transient", "The host answer was lost after opening");
    };
    const answer = await service.publication.open("ab12cd34", {
      title: "fix: ship it",
      presentation: 1,
      draft: true,
    });
    expect(answer).not.toContain(DRAFT_OPEN_WORDS.kept);
    expect(forge.drafts).toEqual([true]);
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toEqual(["fm/task-ab12cd34"]);
  });

  it("leaves askedDraft unset on a refused preflight and clears stale askedDraft on a brand-new ready opening", async () => {
    const { forge, tasks, service } = await contribution(null);
    // Missing story revision refuses in preflight before beforePublish runs.
    const refused = await service.publication.open("ab12cd34", {
      title: "fix: missing story",
      presentation: 99,
      draft: true,
    });
    expect(refused).not.toContain("Opened");
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toBeUndefined();
    // A stale askedDraft from an earlier closed draft is cleared when a new PR opens without draft.
    seedDelivery(tasks, "ab12cd34", { askedDraft: ["fm/task-ab12cd34"] });
    const opened = await service.publication.open("ab12cd34", {
      title: "fix: open ready",
      body: "The story.",
    });
    expect(opened).toContain("Opened pull request #42");
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toBeUndefined();
    expect(forge.drafts).toEqual([false]);
  });

  it("stays a draft once a prerequisite publication's proof and review would mark it ready", async () => {
    const { forge, tasks, service } = await contribution(null);
    const task = tasks.get("ab12cd34");
    if (!task?.branch) throw new Error("The seeded task has no branch.");
    await git(task.repoDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--allow-empty",
      "-m",
      "fix: keep the prompt open",
    ]);
    await git(task.repoDir, ["checkout", "-b", task.branch]);
    const head = await git(task.repoDir, ["rev-parse", task.branch]);
    forge.opened = { ...forge.opened, headSha: head };
    seedDelivery(tasks, task.id, { reviewVerdict: "pass", reviewSha: head });
    approvePrerequisitePublication(tasks, task.id, head);
    const input = { title: "fix: keep the prompt open", body: "The story.", draft: true as const };
    expect(await service.publication.open(task.id, input)).toContain(DRAFT_OPEN_WORDS.kept);
    const published = tasks.get(task.id)?.delivery?.liveValidation?.permissions ?? [];
    expect(published[0]).toMatchObject({ state: "succeeded", request: { head } });
    seedDelivery(tasks, task.id, {
      liveValidation: { ...noSurfaceProof(head), permissions: published },
    });
    await service.checkTool.checkForCrew(task.id);
    // Repeating without draft still keeps it a draft because askedDraft was saved before opening.
    expect(
      await service.publication.open(task.id, {
        title: "fix: keep the prompt open",
        body: "The story.",
      }),
    ).toContain(DRAFT_OPEN_WORDS.kept);
    expect(forge.calls.filter((call) => call.startsWith("markReady"))).toEqual([]);
    expect(forge.change?.draft).toBe(true);
  });

  it("still marks an unasked prerequisite contribution draft ready after proof and review", async () => {
    const { forge, tasks, service } = await contribution(null);
    const task = tasks.get("ab12cd34");
    if (!task?.branch) throw new Error("The seeded task has no branch.");
    await git(task.repoDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--allow-empty",
      "-m",
      "fix: keep the prompt open",
    ]);
    await git(task.repoDir, ["checkout", "-b", task.branch]);
    const head = await git(task.repoDir, ["rev-parse", task.branch]);
    forge.opened = { ...forge.opened, headSha: head };
    seedDelivery(tasks, task.id, { reviewVerdict: "pass", reviewSha: head });
    approvePrerequisitePublication(tasks, task.id, head);
    const opened = await service.publication.open(task.id, {
      title: "fix: keep the prompt open",
      body: "The story.",
    });
    expect(opened).toContain("Opened pull request #42");
    expect(tasks.get(task.id)?.delivery?.askedDraft).toBeUndefined();
    const published = tasks.get(task.id)?.delivery?.liveValidation?.permissions ?? [];
    seedDelivery(tasks, task.id, {
      liveValidation: { ...noSurfaceProof(head), permissions: published },
    });
    await service.checkTool.checkForCrew(task.id);
    expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(1);
    expect((forge.change as ForgeChange | null)?.draft).toBe(false);
  });

  it("saves askedDraft for another branch without holding back the task's own prerequisite draft", async () => {
    const { forge, tasks, service } = await contribution(null);
    const task = tasks.get("ab12cd34");
    if (!task?.branch) throw new Error("The seeded task has no branch.");
    await git(task.repoDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--allow-empty",
      "-m",
      "fix: keep the prompt open",
    ]);
    const otherBranch = "contrib/named-for-upstream";
    await git(task.repoDir, ["checkout", "-b", task.branch]);
    await git(task.repoDir, ["branch", otherBranch]);
    const head = await git(task.repoDir, ["rev-parse", otherBranch]);
    forge.opened = { ...forge.opened, headSha: head };
    const answer = await service.publication.open(task.id, {
      branch: otherBranch,
      title: "fix: open from another branch",
      body: "The story.",
      draft: true,
    });
    expect(answer).toContain(DRAFT_OPEN_WORDS.kept);
    const afterOther = tasks.get(task.id);
    if (!afterOther) throw new Error("The task record was lost.");
    expect(afterOther.delivery?.askedDraft).toEqual([otherBranch]);
    expect(afterOther.delivery?.checkTarget?.branch).toBe(otherBranch);
    seedDelivery(tasks, task.id, {
      checks: {
        headSha: head,
        prNumber: 42,
        items: [{ name: "test", state: "success" }],
        complete: true,
        absenceDeclared: false,
      },
    });
    const afterOtherSettled = tasks.get(task.id);
    if (!afterOtherSettled) throw new Error("The task record was lost.");
    expect(deriveWorkPosture(afterOtherSettled, () => idleFacts)).toEqual({
      state: "idle",
      reason: "captain",
      contributionDraft: true,
    });
    expect(contributionStatusLine(afterOtherSettled)).toContain(
      saidMark(said("taskPostureContributionDraft"), "strong"),
    );

    // Marking that other-branch draft ready on the host refreshes contributionState on check,
    // flipping posture and the note back to Waiting for the maintainers.
    if (forge.change) forge.change = { ...forge.change, draft: false };
    forge.pull = async (number) => ({
      number,
      url: "https://github.com/examples/project/pull/42",
      state: "open",
      merged: false,
      readiness: "clean",
      headSha: head,
      base: "main",
      updatedAt: "2026-12-30T12:00:00Z",
    });
    const otherCheck = await service.checkTool.checkForCrew(task.id);
    const otherChangeId = otherCheck.match(/"change":\{"id":"([^"]+)"/)?.[1];
    if (!otherChangeId) throw new Error(`Missing change_id in check output: ${otherCheck}`);
    const afterOtherReadied = tasks.get(task.id);
    if (!afterOtherReadied) throw new Error("The task record was lost.");
    expect(afterOtherReadied.delivery?.contributionState?.draft).toBeUndefined();
    expect(deriveWorkPosture(afterOtherReadied, () => idleFacts)).toEqual({
      state: "idle",
      reason: "checks",
      maintainers: true,
    });
    expect(contributionStatusLine(afterOtherReadied)).toContain(CONTRIBUTION_WORDS.waiting);

    // The task's own branch still opens an unasked prerequisite draft that reads as waiting for
    // maintainers and graduates automatically once proof and review pass.
    forge.change = null;
    forge.opened = {
      number: 43,
      url: "https://github.com/examples/project/pull/43",
      headSha: head,
    };
    seedDelivery(tasks, task.id, { reviewVerdict: "pass", reviewSha: head });
    approvePrerequisitePublication(tasks, task.id, head);
    await service.publication.open(task.id, {
      branch: task.branch,
      title: "fix: own prerequisite draft",
      body: "The story.",
    });
    const ownDraft = tasks.get(task.id);
    if (!ownDraft) throw new Error("The task record was lost.");
    expect(ownDraft.delivery?.askedDraft).toEqual([otherBranch]);
    expect(ownDraft.delivery?.checkTarget).toBeUndefined();
    seedDelivery(tasks, task.id, {
      checks: {
        headSha: head,
        prNumber: 43,
        items: [{ name: "test", state: "success" }],
        complete: true,
        absenceDeclared: false,
      },
    });
    const ownDraftSettled = tasks.get(task.id);
    if (!ownDraftSettled) throw new Error("The task record was lost.");
    expect(deriveWorkPosture(ownDraftSettled, () => idleFacts)).toEqual({
      state: "idle",
      reason: "checks",
      maintainers: true,
    });
    expect(contributionStatusLine(ownDraftSettled)).toContain(CONTRIBUTION_WORDS.waiting);
    const published = ownDraftSettled.delivery?.liveValidation?.permissions ?? [];
    seedDelivery(tasks, task.id, {
      liveValidation: { ...noSurfaceProof(head), permissions: published },
    });
    await service.checkTool.checkForCrew(task.id);
    expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(1);
    expect((forge.change as ForgeChange | null)?.draft).toBe(false);

    // Re-selecting the first draft via check_change refreshes contributionState back to #42 (draft)
    // even though contributionState held #43 from the task's own branch.
    forge.change = {
      number: 42,
      url: "https://github.com/examples/project/pull/42",
      branch: otherBranch,
      headSha: head,
      title: "fix: open from another branch",
      draft: true,
    };
    forge.pull = async (number) => ({
      number,
      url: "https://github.com/examples/project/pull/42",
      state: "open",
      merged: false,
      readiness: "draft",
      headSha: head,
      base: "main",
      updatedAt: "2026-12-30T12:05:00Z",
    });
    await service.checkTool.checkForCrew(task.id, { change: otherChangeId });
    seedDelivery(tasks, task.id, {
      checks: {
        headSha: head,
        prNumber: 42,
        items: [{ name: "test", state: "success" }],
        complete: true,
        absenceDeclared: false,
      },
    });
    const reselected = tasks.get(task.id);
    if (!reselected) throw new Error("The task record was lost.");
    expect(reselected.delivery?.contributionState).toMatchObject({
      number: 42,
      state: "open",
      draft: true,
    });
    expect(deriveWorkPosture(reselected, () => idleFacts)).toEqual({
      state: "idle",
      reason: "captain",
      contributionDraft: true,
    });
    expect(contributionStatusLine(reselected)).toContain(
      saidMark(said("taskPostureContributionDraft"), "strong"),
    );
  });

  it("saves askedDraft when updating an already-open draft without a saved story", async () => {
    const { tasks, service } = await contribution({
      number: 44,
      url: "https://github.com/examples/project/pull/44",
      branch: "fm/task-ab12cd34",
      headSha: "feedbeef",
      title: "fix: already open draft",
      body: "Old description.",
      draft: true,
    });
    const answer = await service.publication.open("ab12cd34", {
      title: "fix: already open draft",
      body: "New description.",
      draft: true,
    });
    expect(answer).toContain(DRAFT_OPEN_WORDS.kept);
    const updated = tasks.get("ab12cd34");
    if (!updated) throw new Error("The task record was lost.");
    expect(updated.delivery?.askedDraft).toEqual(["fm/task-ab12cd34"]);
    seedDelivery(tasks, "ab12cd34", {
      checks: {
        headSha: "feedbeef",
        prNumber: 44,
        items: [{ name: "test", state: "success" }],
        complete: true,
        absenceDeclared: false,
      },
    });
    const updatedSettled = tasks.get("ab12cd34");
    if (!updatedSettled) throw new Error("The task record was lost.");
    expect(deriveWorkPosture(updatedSettled, () => idleFacts)).toEqual({
      state: "idle",
      reason: "captain",
      contributionDraft: true,
    });
    expect(contributionStatusLine(updatedSettled)).toContain(
      saidMark(said("taskPostureContributionDraft"), "strong"),
    );
  });
});
