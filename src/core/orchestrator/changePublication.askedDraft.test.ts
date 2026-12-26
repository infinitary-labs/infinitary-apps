import { describe, expect, it, vi } from "vitest";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { storyFixture } from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type ForgeChange, ForgeError } from "../forge";
import { git } from "../workspace/git";
import { DRAFT_OPEN_WORDS } from "./changePublication";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The ask: a contribution task opens its upstream pull request from the fork
// as a draft when the person asks for one, and the app leaves it a draft.
describe("an upstream contribution asked for as a draft", () => {
  class DraftForge extends FakeForge {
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
  async function contribution(opened: ForgeChange | null, routed = true) {
    const forge = new DraftForge();
    forge.change = opened;
    const harness = setup({ forge });
    await insertDirectPrTask(harness.tasks, harness.repos, {
      shape: { kind: "fix", rigor: "reviewed", rigor_ask: "reviewed" },
    });
    if (routed) seedDelivery(harness.tasks, "ab12cd34", { contribution: route });
    return { ...harness, forge };
  }
  const writes = (forge: FakeForge) =>
    forge.calls.filter((call) => /^(openChange|updateChangeBody|markReady)/.test(call));

  it("opens the contribution's new pull request as a draft and says the app keeps it one", async () => {
    const { forge, tasks, service } = await contribution(null);
    const said = await service.publication.open("ab12cd34", {
      title: "fix: keep the prompt open",
      body: "The story.",
      draft: true,
    });
    expect(said).toContain("Opened pull request #42");
    expect(said).toContain(DRAFT_OPEN_WORDS.kept);
    expect(forge.drafts).toEqual([true]);
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toBe(42);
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

  it("keeps the asked draft's number when the saved story's read-back fails after it opened", async () => {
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
      const opened = await opening(input);
      forge.fail.changeFor = new ForgeError(
        "transient",
        "GitHub answered 502 to GET /repos/examples/project/pulls/42",
      );
      forge.failChangeForTimes = 1;
      return opened;
    };
    const said = await service.publication.open("ab12cd34", {
      title: "fix: ship it",
      presentation: 1,
      draft: true,
    });
    expect(said).not.toContain(DRAFT_OPEN_WORDS.kept);
    expect(forge.drafts).toEqual([true]);
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toBe(42);
  });

  it("stays a draft once a prerequisite publication's proof and review would mark it ready", async () => {
    const { forge, tasks, service } = await contribution(null);
    const task = tasks.get("ab12cd34");
    if (!task?.branch || !task.repoId) throw new Error("The seeded task has no branch or project.");
    const { branch, repoId } = task;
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
    await git(task.repoDir, ["branch", branch]);
    const head = await git(task.repoDir, ["rev-parse", branch]);
    forge.opened = { ...forge.opened, headSha: head };
    seedDelivery(tasks, task.id, { reviewVerdict: "pass", reviewSha: head });
    const scenario = {
      id: "draft",
      source: "Validate the contribution through its draft pull request.",
      importance: "required" as const,
      action: "Publish the prerequisite draft",
      expected: "The draft pull request opens upstream.",
      adverse: "A lost response is not sent twice.",
      environment: "Disposable project",
      signal: "The host confirms the draft.",
      boundary: "Actual forge publication",
    };
    tasks.delivery.recordLiveValidation(
      task.id,
      {
        kind: "plan",
        previousRevision: 0,
        reason: "This scenario needs an approved draft.",
        scenarios: [scenario],
      },
      { head },
    );
    tasks.delivery.recordLiveValidation(
      task.id,
      {
        kind: "request",
        request: {
          kind: "effect",
          id: "draft-once",
          head,
          scenario: scenario.id,
          action: scenario.action,
          destination: "Disposable project",
          audience: "Project collaborators",
          visibility: "others",
          persistent: true,
          purpose: "Obtain the draft for validation",
          lastingEffects: "One draft and its history",
          cleanup: "Close the draft; history remains",
          access: "Disposable account",
          preChange: false,
          prerequisitePublication: true,
          publication: { repoId, branch },
        },
      },
      { head },
    );
    tasks.delivery.recordLiveValidation(
      task.id,
      {
        kind: "review",
        head,
        revision: 0,
        code: "clear",
        coverage: "complete",
        coverageReason: "The requested publication is the necessary boundary.",
        effects: ["draft-once"],
        omitted: [],
        verdict: "inconclusive",
        reason: "Code cleared; the draft is still unpublished.",
      },
      {
        head,
        reviewer: "reviewer",
        assignment: { head, revision: 0, scenarioRevision: 1, effects: ["draft-once"] },
      },
    );
    tasks.delivery.recordLiveValidation(
      task.id,
      { kind: "decision", request: "draft-once", card: "approve-draft", action: "approve" },
      { head, decision: { offer: "shown" } },
    );
    tasks.delivery.decideLiveValidation(task.id, {
      card: "approve-draft",
      offer: "shown",
      action: "approve",
      label: "Approve the draft",
      head,
    });
    const input = { title: "fix: keep the prompt open", body: "The story.", draft: true as const };
    expect(await service.publication.open(task.id, input)).toContain(DRAFT_OPEN_WORDS.kept);
    const published = tasks.get(task.id)?.delivery?.liveValidation?.permissions ?? [];
    expect(published[0]).toMatchObject({ state: "succeeded", request: { head } });
    seedDelivery(tasks, task.id, {
      liveValidation: { ...noSurfaceProof(head), permissions: published },
    });
    await service.checkTool.checkForCrew(task.id);
    expect(await service.publication.open(task.id, input)).toContain("already open");
    expect(forge.calls.filter((call) => call.startsWith("markReady"))).toEqual([]);
    expect(forge.change?.draft).toBe(true);
  });
});
