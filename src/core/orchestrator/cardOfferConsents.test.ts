import { cardSchema } from "@shared/cards";
import { validationPermissionSchema } from "@shared/liveValidation";
import { describe, expect, it } from "vitest";
import { setup as setupCards } from "../../../tests/helpers/cardServiceHarness";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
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
    const { scenario: _scenario, ...olderPermission } = permission;
    const olderDelivery = {
      ...delivery,
      liveValidation: { ...delivery!.liveValidation!, permissions: [olderPermission] },
    } as unknown as Parameters<typeof cardOfferConsents>[1];
    expect(cardOfferConsents(card, olderDelivery)).toBeUndefined();
    expect(cardOfferConsents({ ...card, offerId: "offer-3" }, delivery)).toEqual([]);
    expect(cardOfferConsents({ ...card, actions: [] }, delivery)).toEqual([]);
    const oldAllowance = {
      mode: "local-only" as const,
      allowanceOffers: [
        { card: "check", offer: "offer-1", action: "yes", covers: "Run the earlier check" },
      ],
    };
    expect(cardOfferConsents(card, oldAllowance)).toEqual([]);
  });
  it("omits approvals from the card snapshot when a saved approval has no scenario", () => {
    const fixture = setupCards();
    const cards = fixture.make();
    seedTask(fixture.tasks, { id: "check", title: "Check sign-in", status: "running" });
    const id = cards.emitCrewmateCard(
      "check",
      {
        title: "Run the sign-in check?",
        body: "<p>The check reads the account.</p>",
        actions: [{ id: "yes", label: "Run check", default: true }],
      },
      "Check sign-in",
      "model",
    );
    const offer = cards.get(id)?.offerId;
    seedDelivery(fixture.tasks, "check", {
      liveValidation: {
        ...noSurfaceProof("head"),
        permissions: [
          {
            request: { kind: "check", id: "signin", head: "head" },
            state: "requested",
            at: 1,
            decision: { card: id, offer, action: "yes" },
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    const card = cards.snapshot().find((entry) => entry.id === id);
    expect(card).toBeDefined();
    expect(card).not.toHaveProperty("consents");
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
    const held = h.supervisor.cards.ended.stack().find((card) => card.id === id);
    expect(held?.offerId).toEqual(first?.offerId);
    expect(held).not.toHaveProperty("consents");
    h.supervisor.cards.closeOut({ kind: "crewmate", taskId }, "idle");
    await tick();
    const revised = h.supervisor.cards.ended.stack().find((card) => card.id === id);
    expect(revised?.offerId).not.toEqual(first?.offerId);
    expect(revised?.consents).toEqual([]);
    expect(h.cards().find((card) => card.id === id)?.consents).toEqual([]);
  });

  it("removes approvals when the author ends a seen approval card", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Check sign-in",
      intent: intentOf("check sign-in"),
    });
    await tick();
    await h.specs[0]?.onCard?.({
      id: "approval",
      title: "Run the check?",
      body: "<p>The check uses the account.</p>",
      actions: [
        { id: "yes", label: "Run check", default: true },
        { id: "no", label: "Not now" },
      ],
      allows: { action: "yes", covers: "Run the sign-in check" },
    });
    crewmate.finishPrompt();
    await tick();
    const card = h.supervisor.cards.ended
      .stack()
      .find((entry) => entry.id === `card-${taskId}-approval`);
    if (!card?.offerId) throw new Error("Approval card was not shown");
    expect(card.consents).toHaveLength(1);
    h.supervisor.cards.seen(card.id, card.offerId);
    await h.specs[0]?.onCloseCard?.({ cardId: card.id, reason: "The check was replaced." });
    const ended = h.supervisor.cards.ended.stack().find((entry) => entry.id === card.id);
    expect(ended?.actions).toEqual([]);
    expect(ended?.consents).toEqual([]);
  });
});
