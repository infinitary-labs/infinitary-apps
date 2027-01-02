import { type LiveValidation, validationAssignment } from "@shared/liveValidation";
import { describe, expect, it } from "vitest";
import {
  codeClearedAt,
  createEnvironment,
  environmentWriteApproved,
  environmentWriteAsked,
  replayAgentsScenario,
} from "../../../tests/helpers/liveValidation";
import {
  decideValidation,
  effectsAwaitingClearance,
  recordValidation,
  takeBackEffectApprovals,
} from "./liveValidation";

/**
 * Outside request #4105: "An unstarted validation effect request can be
 * withdrawn with a reason. Its history is kept, and its unsendable status is
 * visible in the task and in independent review." The maintainers' crew
 * found that for a request the captain had approved only changing or
 * dropping its plan step held: leaving it out of one review did not, and
 * neither did taking back the approval. Each case starts from INF-16040's
 * environment write, whose yes carries to later versions, so only a
 * withdrawal that holds keeps a later review or commit from sending it.
 */
const HEAD = "dd1d8369e4dabcd61f405c83387c6b8c80552e8b";
const NEXT = "c724ccefc0dfb3c98b9ec9ba6685957e301b1a65";
const WRITE = createEnvironment(HEAD).id;
const CARD = "create-environment";
const REASON = "The environment already exists, so the check reads it instead of creating it.";

const at = (head: string, when = 5) => ({ head, deviceId: null, at: when });
const withdraw = (state: LiveValidation, request = WRITE) =>
  recordValidation(state, { kind: "withdraw", request, reason: REASON }, at(HEAD));
const start = (state: LiveValidation, head: string) =>
  recordValidation(
    state,
    { kind: "effect-state", request: WRITE, state: "started", evidence: "Send the write." },
    at(head, 6),
  );

describe("Outside request #4105: a withdrawn effect request is never sent", () => {
  it("keeps an approved write's history and reason, and no later review, commit or start sends it", () => {
    const approved = environmentWriteApproved(HEAD);
    // What the withdrawal stops: the captain's yes carries to a later version once its code is cleared.
    expect(start(codeClearedAt(approved, NEXT, 6, [WRITE]), NEXT).permissions[0]?.state).toBe(
      "started",
    );
    const withdrawn = withdraw(approved);
    expect(withdrawn.permissions[0]).toMatchObject({
      state: "expired",
      withdrawal: { at: 5, reason: REASON, by: "crewmate" },
      decision: { card: CARD },
      answer: { label: "Create it" },
    });
    expect(validationAssignment(withdrawn, NEXT).effects).toEqual([]);
    expect(() => codeClearedAt(withdrawn, NEXT, 6, [WRITE])).toThrow(
      "Only effects assigned to this review may be cleared.",
    );
    const reviewedLater = codeClearedAt(withdrawn, NEXT, 6, []);
    for (const [state, head] of [
      [withdrawn, HEAD],
      [reviewedLater, NEXT],
    ] as const)
      expect(() => start(state, head)).toThrow(
        `Request ${WRITE} is withdrawn: you withdrew it (${JSON.stringify(REASON)}), so it never starts`,
      );
    expect(effectsAwaitingClearance(reviewedLater, NEXT)).toEqual([]);
  });

  it("lets the same write be asked again only under a new id", () => {
    const approved = environmentWriteApproved(HEAD);
    const again = createEnvironment(HEAD, "effect-env-create-2");
    expect(() => recordValidation(approved, { kind: "request", request: again }, at(HEAD))).toThrow(
      `The captain already approved ${WRITE}`,
    );
    const withdrawn = withdraw(approved);
    expect(
      recordValidation(withdrawn, { kind: "request", request: again }, at(HEAD)).permissions.at(-1),
    ).toMatchObject({ request: { id: again.id }, state: "requested" });
    expect(() =>
      recordValidation(withdrawn, { kind: "request", request: createEnvironment(HEAD) }, at(HEAD)),
    ).toThrow(`Request ${WRITE} is withdrawn`);
  });

  it("withdraws a request its card still asks, so neither binding that card nor its click approves it", () => {
    const asked = codeClearedAt(environmentWriteAsked(HEAD), HEAD, 2, [WRITE]);
    const decision = { kind: "decision", request: WRITE, card: CARD, action: "create" } as const;
    const offer = { ...at(HEAD, 3), decision: { offer: "create-environment-offer" } };
    const withdrawn = withdraw(recordValidation(asked, decision, offer));
    const clicked = decideValidation(withdrawn, {
      card: CARD,
      offer: "create-environment-offer",
      action: "create",
      label: "Create it",
      head: HEAD,
      at: 7,
    });
    expect(clicked.permissions[0]).toMatchObject({
      state: "expired",
      withdrawal: { by: "crewmate" },
    });
    expect(clicked.permissions[0]?.answer).toBeUndefined();
    expect(() => recordValidation(withdrawn, decision, offer)).toThrow(
      `Request ${WRITE} is withdrawn`,
    );
  });

  it("refuses to withdraw what started, ran, is no effect or was never recorded, saying what holds instead", () => {
    const approved = environmentWriteApproved(HEAD);
    const started = start(approved, HEAD);
    expect(() => withdraw(started)).toThrow(
      `Request ${WRITE} started and has no known outcome, so it cannot be withdrawn`,
    );
    const succeeded = recordValidation(
      started,
      { kind: "effect-state", request: WRITE, state: "succeeded", evidence: "It answered 201." },
      at(HEAD, 7),
    );
    expect(() => withdraw(succeeded)).toThrow(
      `Request ${WRITE} already ran (succeeded), so nothing of it is left to withdraw.`,
    );
    const check = {
      ...replayAgentsScenario,
      resources: "The intake plan's token",
      cost: "One replay of the method's cases",
    };
    const planned = recordValidation(
      approved,
      {
        kind: "plan",
        previousRevision: approved.scenarioRevision,
        reason: "The replay reads the intake plan's token.",
        scenarios: [approved.scenarios[0]!, check],
      },
      at(HEAD),
    );
    const checkAsked = recordValidation(
      planned,
      {
        kind: "request",
        request: { kind: "check", id: "replay-ask", head: HEAD, scenario: check.id },
      },
      at(HEAD),
    );
    expect(() => withdraw(checkAsked, "replay-ask")).toThrow(
      "Request replay-ask is a check request, and only an effect request is withdrawn.",
    );
    expect(() => withdraw(approved, "no-such-request")).toThrow(
      "No request no-such-request is recorded on this task",
    );
  });

  it("withdraws the captain's approval when they take back their yes on its card, and leaves a started one as it ran", () => {
    const approved = environmentWriteApproved(HEAD);
    const taken = takeBackEffectApprovals(approved, CARD, 9);
    expect(taken.withdrawn.map(({ request }) => request.id)).toEqual([WRITE]);
    expect(taken.state.permissions[0]).toMatchObject({
      state: "expired",
      withdrawal: { at: 9, by: "captain" },
    });
    expect(taken.state.stateRevision).toBe((approved.stateRevision ?? 0) + 1);
    expect(() => start(codeClearedAt(taken.state, NEXT, 10, []), NEXT)).toThrow(
      `Request ${WRITE} is withdrawn: the captain took back their yes on its card`,
    );
    expect(takeBackEffectApprovals(approved, "another-card", 9).withdrawn).toEqual([]);
    const started = start(approved, HEAD);
    expect(takeBackEffectApprovals(started, CARD, 9)).toEqual({ state: started, withdrawn: [] });
  });
});
