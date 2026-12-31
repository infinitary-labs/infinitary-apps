import type { PullReview } from "@shared/pullReview";
import { describe, expect, it, vi } from "vitest";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import type { ForgeCheckState, ForgePull } from "../forge";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

vi.setConfig({ testTimeout: 180_000 });

/**
 * The captain's answer for a merge that waited for the checks ready starts, where GitHub requires a
 * review the sign-in may skip: "Merge on that first click". The choice as it was offered: the merge
 * goes past the required review by itself once the checks pass, "only for that click, at that
 * version, and never past a changes request".
 *
 * A bounded check: every combination of the values below, each a kept approval's own run on the
 * real ChangeMerge over a pull request GitHub reads as blocked.
 */
const APPROVED = "feedbeef";
const CLICKS = ["said to merge without an approval", "promised to wait"] as const;
const SENDS = [
  { name: "this click sent it", sent: { approval: "click", head: APPROVED } },
  { name: "this click sent an earlier version", sent: { approval: "click", head: "earlier0" } },
  { name: "another click sent it", sent: { approval: "another", head: APPROVED } },
  { name: "someone else marked it ready", sent: undefined },
];
const alice = [{ name: "alice" }];
const REVIEWS: (PullReview | undefined)[] = [
  { state: "required", waitsOn: alice },
  { state: "changes-requested", changesBy: alice },
  { state: "unknown" },
  { state: "none" },
  { state: "approved" },
  undefined,
];
const CHECKS: ForgeCheckState[] = ["success", "pending", "failure"];

class BlockedForge extends FakeForge {
  review: PullReview | undefined;
  async pull(number: number): Promise<ForgePull> {
    return {
      number,
      state: "open",
      merged: false,
      headSha: APPROVED,
      base: "main",
      branch: "fm/task-ab12cd34",
      headRepo: "x/y",
      title: "fix: ship the meter",
      readiness: "blocked",
      ...(this.review ? { review: this.review } : {}),
    };
  }
}

describe("a waited merge passes a required review only on the click that sent the draft and said so (bounded)", () => {
  it("holds for every click, send, review, sign-in and check result", async () => {
    let cases = 0;
    let merged = 0;
    for (const click of CLICKS)
      for (const { name, sent } of SENDS)
        for (const review of REVIEWS)
          for (const maySkip of review ? [true, false] : [false])
            for (const check of CHECKS) {
              cases += 1;
              const forge = new BlockedForge();
              forge.states = [check];
              forge.review = review && {
                ...review,
                ...(maySkip ? { signInMaySkip: true as const } : {}),
              };
              const harness = setup({ forge });
              await insertDirectPrTask(harness.tasks, harness.repos);
              harness.tasks.delivery.recordChangeEvidence("ab12cd34", {
                prNumber: 23,
                reviewDraft: {
                  number: 23,
                  draft: false,
                  ...(sent ? { sent: { ...sent, at: 1 } } : {}),
                },
              });
              const answer = await harness.service.merges.merge("ab12cd34", {
                head: APPROVED,
                prNumber: 23,
                unattended: true,
                approval: "click",
                ...(click === CLICKS[0] ? { withoutApproval: true as const } : {}),
                beforeDispatch: () => undefined,
              });
              // Worked out from the captain's choice alone, never from the code.
              const goes =
                click === "said to merge without an approval" &&
                name === "this click sent it" &&
                review?.state === "required" &&
                maySkip &&
                check === "success";
              const where = `${click}; ${name}; review ${review?.state}; may skip ${maySkip}; ${check}`;
              expect(answer.ok, where).toBe(goes);
              expect(forge.calls.filter((call) => call.startsWith("putIn")).length, where).toBe(
                goes ? 1 : 0,
              );
              if (goes) merged += 1;
              await freeSpentMemory();
            }
    expect(cases).toBe(2 * 4 * (5 * 2 + 1) * 3);
    expect(merged).toBe(1);
  });
});
