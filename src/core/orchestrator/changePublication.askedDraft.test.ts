import { describe, expect, it, vi } from "vitest";
import {
  approvePrerequisitePublication,
  noSurfaceProof,
} from "../../../tests/helpers/liveValidation";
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
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toBe(true);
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
      expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toBe(true);
      await opening(input);
      throw new ForgeError("transient", "The host answer was lost after opening");
    };
    const said = await service.publication.open("ab12cd34", {
      title: "fix: ship it",
      presentation: 1,
      draft: true,
    });
    expect(said).not.toContain(DRAFT_OPEN_WORDS.kept);
    expect(forge.drafts).toEqual([true]);
    expect(tasks.get("ab12cd34")?.delivery?.askedDraft).toBe(true);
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
    seedDelivery(tasks, "ab12cd34", { askedDraft: true });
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
    await git(task.repoDir, ["branch", task.branch]);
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
    await git(task.repoDir, ["branch", task.branch]);
    const head = await git(task.repoDir, ["rev-parse", task.branch]);
    forge.opened = { ...forge.opened, headSha: head };
    seedDelivery(tasks, task.id, { reviewVerdict: "pass", reviewSha: head });
    approvePrerequisitePublication(tasks, task.id, head);
    await service.publication.open(task.id, {
      title: "fix: keep the prompt open",
      body: "The story.",
    });
    expect(tasks.get(task.id)?.delivery?.askedDraft).toBeUndefined();
    const published = tasks.get(task.id)?.delivery?.liveValidation?.permissions ?? [];
    seedDelivery(tasks, task.id, {
      liveValidation: { ...noSurfaceProof(head), permissions: published },
    });
    await service.checkTool.checkForCrew(task.id);
    expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(1);
    expect(forge.change?.draft).toBe(false);
  });
});
