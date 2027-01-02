/**
 * Outside request #4105: "An unstarted validation effect request can be
 * withdrawn with a reason. Its history is kept, and its unsendable status is
 * visible in the task and in independent review." The maintainers' crew saw
 * an effect the captain approved on its card still start after they took
 * that yes back. These cases play a reviewed task through the crew's and the
 * captain's own doors: the report, the card tool, the first mate's take-back
 * and the card's buttons.
 */

import * as m from "@shared/i18n/messages.generated";
import type { ValidationScenario } from "@shared/liveValidation";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  reviewTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedProject } from "../workspace/seedProject";
import type { CardRead } from "./cardThreads";

fakeCrewTimersEachTest();

const STEPS = {
  dev: { action: "Run the backfill once on the development data", label: "Run the backfill" },
  publish: { action: "Publish keel 1.0.0 to the package host", label: "Publish it" },
} as const;
type Step = keyof typeof STEPS;

const scenario = (step: Step): ValidationScenario => ({
  id: `${step}-step`,
  source: "Backfill the table and publish the package.",
  importance: "required",
  action: STEPS[step].action,
  expected: "The step finishes once.",
  adverse: "A second run starts.",
  environment: "The person's own development data and package host",
  signal: "One line in the log",
  boundary: "The development data and the package host",
});

/** A reviewed builder whose two steps a review cleared, each asked on its own card. */
async function asked() {
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate();
  const h = setup(builder, { crewmates: [reviewer] });
  seedProject(h.db, {
    id: "keel",
    name: "keel",
    path: scratchDir("infinitary-keel-"),
    origin: "https://github.com/octo/keel.git",
    delivery: "direct-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Backfill the table",
    intent: intentOf("Backfill the table and publish the package."),
    repoId: "keel",
    shape: { rigor_ask: "reviewed" },
  });
  await tick();
  const head = "a".repeat(40);
  vi.mocked(h.workspace.branchHead).mockResolvedValue(head);
  const spec = h.specs[0];
  if (!spec?.onReport || !spec.onCard) throw new Error("the builder has no doors");
  const { onReport, onCard } = spec;
  await onReport("The plan.", undefined, {
    validation: {
      kind: "plan",
      previousRevision: 0,
      reason: "Both steps need the person's answer.",
      scenarios: [scenario("dev"), scenario("publish")],
    },
  });
  for (const step of ["dev", "publish"] as const)
    await onReport(`The ${step} step needs an answer.`, undefined, {
      validation: {
        kind: "request",
        request: {
          kind: "effect",
          id: `${step}-ask`,
          head,
          scenario: `${step}-step`,
          action: STEPS[step].action,
          destination: step === "dev" ? "The development data" : "The package host",
          audience: "Everyone who reads it",
          visibility: "others",
          persistent: true,
          purpose: "Finish the step the task names.",
          lastingEffects: "What the step writes stays.",
          cleanup: "None",
          access: "The person's own access",
          preChange: false,
          prerequisitePublication: false,
        },
      },
    });
  await reportTurn(builder, taskId, "Both steps wait for review.");
  const { taskId: reviewId } = await h.supervisor.intake.commission({
    title: "Review",
    intent: intentOf("Review the backfill and its two steps."),
    shape: { review_of: taskId },
  });
  await tick();
  await reviewTurn(h, reviewer, 1, reviewId, "The code is clear.", {
    code: "clear",
    coverage: "complete",
    coverageReason: "Both steps are covered.",
    effects: ["dev-ask", "publish-ask"],
    verdict: "inconclusive",
    reason: "Neither step has run.",
  });
  await tick();
  const cards = {} as Record<Step, string>;
  for (const step of ["dev", "publish"] as const) {
    const answer = await onCard({
      title: `${STEPS[step].label}?`,
      body: "<p>Nothing runs before you answer.</p>",
      validationDecision: { request: `${step}-ask`, action: "yes" },
      actions: [
        { id: "yes", label: STEPS[step].label, default: true },
        { id: "no", label: "Not now" },
      ],
    });
    // The answer opens with the card's id.
    cards[step] = String(answer).split(" ")[0] ?? "";
  }
  await reportTurn(builder, taskId, "Both steps wait for your answers.");
  const start = (step: Step) =>
    onReport(`Starting the ${step} step.`, undefined, {
      validation: {
        kind: "effect-state",
        request: `${step}-ask`,
        state: "started",
        evidence: `Send the ${step} step.`,
      },
    });
  const stateOf = (step: Step) =>
    h.tasks
      .get(taskId)
      ?.delivery?.liveValidation?.permissions.find((one) => one.request.id === `${step}-ask`);
  const consentOf = async (step: Step) =>
    (JSON.parse((await spec.onReadCard?.(cards[step])) ?? "{}") as CardRead).consent;
  return { ...h, builder, taskId, onReport, cards, start, stateOf, consentOf };
}

describe("Outside request #4105: a validation effect request that is withdrawn never starts", () => {
  it("withdraws the captain's yes on an effect's own card when they take it back, and leaves their other yes", async () => {
    const { supervisor, builder, taskId, cards, start, stateOf, consentOf } = await asked();
    supervisor.cardActions.act(cards.dev, "yes");
    supervisor.cardActions.act(cards.publish, "yes");
    await tick();
    await endTurn(builder, taskId, "I read both answers.");
    expect([stateOf("dev")?.state, stateOf("publish")?.state]).toEqual(["approved", "approved"]);
    const taken = supervisor.overrides.withdrawAllowance(taskId, cards.dev);
    expect(taken.ok).toBe(true);
    expect(taken.text).toContain("Withdrew the captain's approval of validation effect dev-ask");
    await supervisor.steer.steerCrewmate(taskId, "Go on with the steps.");
    await tick();
    const served = [
      ...builder.promptCalls,
      ...builder.steer.mock.calls.map(([text]) => String(text)),
    ].join("\n");
    expect(served).toContain(
      `The captain took back their yes "${STEPS.dev.label}", which covered "${STEPS.dev.action}"`,
    );
    await expect(start("dev")).rejects.toThrow(
      "Request dev-ask is withdrawn: the captain took back their yes on its card, so it never starts",
    );
    expect(stateOf("dev")).toMatchObject({
      state: "expired",
      answer: { label: STEPS.dev.label },
      withdrawal: { by: "captain" },
    });
    expect(await consentOf("dev")).toMatchObject({ state: "taken-back", by: "captain" });
    await start("publish");
    expect(stateOf("publish")?.state).toBe("started");
  });

  it("takes the buttons off a card that still asks a request its builder withdrew, so no click approves it", async () => {
    const { supervisor, taskId, tasks, onReport, cards, start, stateOf, consentOf } = await asked();
    const reason = "The backfill already ran by hand, so the check reads the table instead.";
    const receipt = await onReport("The backfill is not needed.", undefined, {
      validation: { kind: "withdraw", request: "dev-ask", reason },
    });
    expect(receipt).toContain(`the app removed the buttons of card ${cards.dev}, which asked it`);
    expect(supervisor.cards.get(cards.dev)).toMatchObject({
      actions: [],
      title: m.cardValidationWithdrawnTitle(),
    });
    expect(supervisor.cards.get(cards.publish)?.actions).toHaveLength(2);
    expect(() => supervisor.cardActions.act(cards.dev, "yes")).toThrow(
      "This choice is not offered on this card.",
    );
    expect(stateOf("dev")).toMatchObject({ state: "expired", withdrawal: { reason } });
    expect(stateOf("dev")?.answer).toBeUndefined();
    expect(await consentOf("dev")).toMatchObject({ state: "withdrawn", by: "crewmate" });
    expect(tasks.timeline(taskId).map((event) => event.text)).toContain(
      "Live validation: withdrawal",
    );
    await expect(start("dev")).rejects.toThrow("Request dev-ask is withdrawn: you withdrew it");
  });
});
