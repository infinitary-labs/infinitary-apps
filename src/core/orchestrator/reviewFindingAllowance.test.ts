import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

describe("Review finding consent", () => {
  // The review-consent follow-up requires a refusal before a yes the builder cannot use is offered.
  it("refuses a general allowance before showing the finding or keeping an offer", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const { db, specs, supervisor, tasks, workspace } = setup(builder, { crewmates: [reviewer] });
    const project = seedProject(db, {
      id: "meterlab",
      name: "meterlab",
      path: scratchDir("infinitary-meterlab-"),
      origin: "https://github.com/octo/meterlab.git",
      delivery: "direct-pr",
    });
    const { taskId: builderId } = await supervisor.intake.commission({
      title: "Fix the meter's empty state",
      intent: intentOf("show the empty meter before its first reading"),
      repoId: project.id,
    });
    await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(1));
    vi.mocked(workspace.branchHead).mockResolvedValue("fa6168c9f6e13396be2b4150b131266f5cd64904");
    await endTurn(builder, builderId, "The empty-state fix is ready for review.");
    const { taskId: reviewId } = await supervisor.intake.commission({
      title: "Review the meter fix",
      intent: intentOf("review the empty-state wording"),
      repoId: project.id,
      shape: { review_of: builderId },
    });
    await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(1));
    const emit = specs[1]?.onCard;
    if (!emit) throw new Error("The assigned reviewer has no card tool.");

    await expect(async () =>
      emit({
        id: "staging-preview",
        title: "Use the staging preview to check the meter?",
        body: "<p>The preview would let us read the empty-state wording without changing it.</p>",
        actions: [
          { id: "preview", label: "Use the preview", default: true },
          { id: "not-now", label: "Not now" },
        ],
        allows: {
          action: "preview",
          covers: "Read the meter's empty state on the staging preview",
        },
      }),
    ).rejects.toThrow(/Review finding cards cannot use allows.*validation_request/);
    expect(supervisor.cards.newestForTask(reviewId)).toBeUndefined();
    for (const task of [reviewId, builderId]) {
      expect(tasks.get(task)?.delivery?.allowanceOffers).toBeUndefined();
      expect(tasks.get(task)?.delivery?.captainAllowances).toBeUndefined();
    }
  });
});
