/**
 * A typed review counts as clearance only once its verdict is written
 * (docs/inbox.md, "A report a failed turn kept"): the report tool saves it
 * on the builder's record as pending, and the turn's counted end writes the
 * verdict and settles it in one write. A turn that stops between the two
 * leaves a review that clears nothing.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup,
  tick,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { failTurn } from "../../../tests/helpers/idleLadderHarness";
import { validationCodeClearance } from "../tasks/liveValidation";
import type { CrewmateSpec } from "./crewSession";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

describe("a reviewer's typed review before its turn ends", () => {
  it("clears nothing while its turn fails after the report, and settles with the verdict once a turn counts", async () => {
    const repo = gitRepo();
    try {
      const [builder, reviewer] = [fakeCrewmate(), fakeCrewmate()];
      const { supervisor, tasks, repos, workspace, specs } = setup(builder, {
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, taskId, "The meter test awaits the queue flush.");
      const head = execFileSync("git", ["-C", repo.dir, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim();
      vi.mocked(workspace.branchHead).mockResolvedValue(head);
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: taskId },
      });
      await tick();
      const report = () =>
        (specs[1] as CrewmateSpec).onReport?.("Code clear.", undefined, {
          validation: typedReview(tasks, reviewId, { code: "clear" }),
        });
      const validation = () => tasks.get(taskId)?.delivery?.liveValidation;

      await report();
      expect(validation()?.reviews.at(-1)).toMatchObject({ head, pending: true });
      await failTurn(reviewer, reviewId, "API Error: 529 Overloaded");
      await tick();
      expect(validation()?.reviews.at(-1)?.pending).toBe(true);
      expect(validationCodeClearance(validation(), head)).toBeUndefined();
      expect(tasks.get(taskId)?.delivery?.reviewedAt).toBeUndefined();

      await report();
      await reportTurn(reviewer, reviewId, "Code clear.");
      await tick();
      const reviews = validation()?.reviews ?? [];
      expect(reviews.map((entry) => entry.pending)).toEqual([true, undefined]);
      expect(validationCodeClearance(validation(), head)).toBe(reviews.at(-1));
      expect(tasks.get(taskId)?.delivery?.reviewSha).toBe(head);
    } finally {
      repo.dispose();
    }
  });
});
