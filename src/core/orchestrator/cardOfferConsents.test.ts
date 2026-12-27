import { cardSchema } from "@shared/cards";
import { validationPermissionSchema } from "@shared/liveValidation";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { cardOfferConsents } from "./cardConsents";

fakeCrewTimersEachTest();

describe("issue 958 card approval metadata", () => {
  it("exposes only requested validation approvals for the shown action and offer", () => {
    const card = cardSchema.parse({
      id: "check",
      author: "crewmate",
      priority: 1,
      title: "Run the check?",
      meta: "",
      body: "<p>Check the sign-in.</p>",
      actions: [{ id: "yes", label: "Run check" }],
      status: "ready",
      createdAt: 1,
      offerId: "offer-2",
    });
    const scenario = {
      id: "signin",
      source: "Check sign-in",
      importance: "required",
      action: "Check sign-in",
      expected: "The account is named",
      adverse: "The account is unavailable",
      environment: "The app",
      signal: "The account name",
      boundary: "The account",
      resources: "The signed-in account",
      cost: "One read",
    };
    const permission = validationPermissionSchema.parse({
      request: { kind: "check", id: "check-signin", head: "a".repeat(40), scenario: "signin" },
      scenario,
      state: "requested",
      at: 1,
      decision: { card: "check", offer: "offer-2", action: "yes" },
    });
    const delivery = {
      mode: "local-only" as const,
      liveValidation: {
        scenarioRevision: 1,
        scenarios: [permission.scenario],
        plans: [],
        runs: [],
        reviews: [],
        permissions: [permission],
      },
    } as Parameters<typeof cardOfferConsents>[1];
    expect(cardOfferConsents(card, delivery)).toEqual([
      {
        kind: "check",
        action: "yes",
        covers:
          'Runs of the check "Check sign-in" that use only "The signed-in account" and cost no more than "One read" each',
        runsOneStoppedCall: false,
      },
    ]);
    expect(cardOfferConsents({ ...card, offerId: "offer-3" }, delivery)).toEqual([]);
    expect(cardOfferConsents({ ...card, actions: [] }, delivery)).toEqual([]);
  });
  it("publishes the marked yes on the shown offer and removes it on revision", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Check the sign-in",
      intent: intentOf("check the sign-in"),
    });
    await tick();
    const emit = h.specs[0]?.onCard;
    if (!emit) throw new Error("Card emission unavailable");
    const actions = [
      { id: "yes", label: "Run check", default: true },
      { id: "no", label: "Not now" },
    ];
    await emit({
      id: "approval",
      title: "Run the check?",
      body: "<p>The check uses the account.</p>",
      actions,
      allows: { action: "yes", covers: "Run the sign-in check against the account" },
    });
    crewmate.finishPrompt();
    await tick();
    const id = `card-${taskId}-approval`;
    const first = h.supervisor.cards.ended.stack().find((card) => card.id === id);
    expect(first?.consents).toEqual([
      {
        kind: "allowance",
        action: "yes",
        covers: "Run the sign-in check against the account",
        runsOneStoppedCall: false,
      },
    ]);
    expect(h.cards().find((card) => card.id === id)?.consents).toEqual(first?.consents);
    await emit({
      id: "approval",
      title: "Run a different check?",
      body: "<p>The first approval no longer applies.</p>",
      actions,
    });
    h.supervisor.cards.closeOut({ kind: "crewmate", taskId }, "idle");
    await tick();
    const revised = h.supervisor.cards.ended.stack().find((card) => card.id === id);
    expect(revised?.offerId).not.toEqual(first?.offerId);
    expect(revised?.consents).toEqual([]);
    expect(h.cards().find((card) => card.id === id)?.consents).toEqual([]);
  });
});
