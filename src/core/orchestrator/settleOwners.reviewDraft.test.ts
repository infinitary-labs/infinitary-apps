/**
 * The crew's review draft in a project whose merges need a review (INF-8759
 * piece 2, docs/forge.md, "A project whose merges need a review"), as the
 * settle owners hold it: the merge card's words before the click, the click
 * marking the draft ready once and keeping the approval, Activity naming who
 * the host asked, and the kept merge waiting on the checks the ready pull
 * request starts. Each case drives a real CrewSupervisor through the crew
 * harness (tests/helpers/crewHarness.ts); the kept merge fixture
 * (tests/helpers/crewHarnessGit.ts) is a real project folder.
 */

import type { ForgeChange } from "@core/forge";
import { passesHold } from "@shared/cards";
import { MERGE_WORDS } from "@shared/vocabulary";
import { describe, expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import {
  APPROVED,
  approved,
  editPolicies,
  repairTurn,
} from "../../../tests/helpers/crewHarnessGit";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const alice = { name: "alice" };
const owners = { name: "acme/web-owners", team: true as const, codeOwner: true as const };

/** The approved fixture's pull request #7 as the crew's draft, its checks skipping drafts. */
async function drafted() {
  const h = await approved();
  h.repos.configure(h.tasks.get(h.taskId)?.repoId ?? "", { reviewGate: true });
  const readied: string[] = [];
  h.forge.readiness = "draft";
  h.forge.states = [];
  h.forge.review = { state: "none", asks: [alice, owners] };
  // GitHub marks it ready, asks its code owners and starts its checks.
  Object.assign(h.forge, {
    markReady: async (change: ForgeChange, beforeSend: () => void) => {
      beforeSend();
      readied.push(change.headSha);
      h.forge.readiness = "blocked";
      h.forge.review = { state: "required", waitsOn: [alice, owners] };
      h.forge.states = ["pending"];
      return { ...change, draft: false };
    },
  });
  h.tasks.delivery.recordChangeEvidence(h.taskId, { reviewDraft: { number: 7, draft: true } });
  await h.checkService.checks.readForOffer(h.taskId);
  const merge = () =>
    h.supervisor.cards
      .get(h.card.id)
      ?.actions.find((action) => action.effect?.kind === "merge" && !passesHold(action));
  const activity = () =>
    h.tasks
      .timeline(h.taskId)
      .filter((event) => event.text.startsWith("Sent "))
      .map((event) => event.text);
  return { ...h, readied, merge, activity };
}

describe("a review draft the captain's click sends for review (INF-8759 piece 2)", () => {
  // The approved plan: "The merge button reads Send for review. One click
  // marks the draft ready through forge.markReady and keeps the merge
  // approval. Activity then reads Sent #42 for review; GitHub asked @alice
  // and @acme/web-owners", and the merge waits for checks after the draft is ready.
  it("offers Send for review, marks the draft ready once on the click, and keeps the approval waiting on its checks", async () => {
    const h = await drafted();
    expect(h.merge()?.label).toBe(MERGE_WORDS.sendForReview);
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() =>
      expect(h.authorization()).toMatchObject({
        status: "standing",
        waiting: { on: "checks", head: APPROVED },
      }),
    );
    expect(h.readied).toEqual([APPROVED]);
    expect(h.forge.merges).toEqual([]);
    expect(h.activity()).toEqual(["Sent #7 for review; GitHub asked @alice and @acme/web-owners."]);
    expect(h.tasks.get(h.taskId)?.delivery?.reviewDraft).toMatchObject({
      number: 7,
      draft: false,
      sent: { head: APPROVED, asked: [alice, owners] },
    });
    await h.supervisor.disposeAll();
  });

  // Issue #4093: "When the person asked for drafts only, ... a project that
  // merges without asking, must not mark it ready without their click."
  it("leaves a draft the person asked for to their click when the project merges without asking", async () => {
    const h = await drafted();
    h.tasks.delivery.recordChangeEvidence(h.taskId, { draftAsked: true });
    await editPolicies(h, { autonomy: true });
    await h.supervisor.settling.settle.settleTaskDetailed(h.taskId, "merge-pr");
    await tick();
    expect(h.readied).toEqual([]);
    expect(h.forge.merges).toEqual([]);
    expect(h.authorization()).toBeUndefined();
    expect(h.merge()?.label).toBe(MERGE_WORDS.sendForReview);

    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() => expect(h.readied).toEqual([APPROVED]));
    expect(h.authorization()).toMatchObject({ status: "standing", issuer: "captain" });
    await h.supervisor.disposeAll();
  });

  // Issue #4093: "a draft choice that holds until the person's click". An
  // approval from their recorded words took its merge card down, so the click
  // needs a new one at the same version.
  it("puts up a new merge card over an approval from recorded words once the person asked for drafts only", async () => {
    const h = await drafted();
    const task = h.tasks.get(h.taskId);
    h.supervisor.cards.takeDown(h.card.id, "approved-by-captain-words");
    seedDelivery(h.tasks, h.taskId, {
      mergeAuthorization: standingApproval({
        card: { id: h.card.id, offerId: h.card.offerId ?? "", actionId: "merge-pr" },
        target: {
          ...standingApproval().target,
          repoId: task?.repoId ?? "",
          name: "r",
          prNumber: 7,
          branch: task?.branch ?? "",
        },
        approvedHead: APPROVED,
        fromWords: true,
      }),
    });
    const again = async () => h.emit("Ready again");
    await repairTurn(h, async () => {
      await expect(again()).rejects.toThrow("merge approval is kept and covers");
      h.tasks.delivery.recordChangeEvidence(h.taskId, { draftAsked: true });
      await again();
    });
    expect(h.authorization()?.status).toBe("superseded");
    expect(h.readied).toEqual([]);
    const card = h.cards().find((entry) => entry.title === "Ready again");
    if (!card) throw new Error("No new merge card");
    h.supervisor.cardActions.act(card.id, "merge");
    await vi.waitFor(() => expect(h.readied).toEqual([APPROVED]));
    expect(h.authorization()).toMatchObject({ status: "standing", issuer: "captain" });
    expect(h.authorization()?.fromWords).toBeUndefined();
    await h.supervisor.disposeAll();
  });

  // INF-8780, the captain's answer: "Show Merge the pull request for such
  // sign-ins; still merges at once."
  it("offers Merge the pull request to a sign-in the host lets skip the review", async () => {
    const h = await drafted();
    h.forge.review = { state: "none", asks: [alice], signInMaySkip: true };
    await h.checkService.checks.readForOffer(h.taskId);
    expect(h.merge()?.label).toBe(MERGE_WORDS["merge-pr"]);
    await tick();
    await h.supervisor.disposeAll();
  });
});
