import type { IntegrationAsk, WriteAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { cardOfferConsents } from "./cardConsents";
import { integrationApprovalCard } from "./integrationApprovalCard";

fakeCrewTimersEachTest();

const draft: IntegrationAsk = {
  id: "draft-one",
  kind: "integration",
  by: "firstmate",
  integration: "google",
  connection: "google-1",
  place: "Google",
  action: "gmail_draft",
  label: "Draft an email",
  effect: "changes",
  input: '{"subject":"Venue"}',
  at: 1,
};

describe("current-offer metadata is unavailable for unrepresented approval sources", () => {
  it.each([1, 2])("omits metadata for %i host integration call(s)", (count) => {
    const asks = [draft, { ...draft, id: "draft-two" }].slice(0, count);
    const card = integrationApprovalCard(asks, undefined, { id: "draft-card" });
    const delivery = {
      mode: "local-only" as const,
      writeAsks: asks.map((ask) => ({ ...ask, card: card.id })),
    };
    expect(cardOfferConsents(card, delivery)).toBeUndefined();
  });
  it("omits metadata for an unfamiliar recorded ask kind", () => {
    const card = integrationApprovalCard(draft, undefined, { id: "draft-card" });
    card.actions = [{ id: "yes", label: "Continue" }];
    const unknown = { id: "future", kind: "future", card: card.id, at: 1 } as unknown as WriteAsk;
    expect(cardOfferConsents(card, { mode: "local-only", writeAsks: [unknown] })).toBeUndefined();
  });
  it("omits a conditional allowance that the metadata cannot describe", () => {
    const card = {
      ...integrationApprovalCard(draft),
      id: "conditional",
      offerId: "offer-1",
      actions: [{ id: "yes", label: "Continue" }],
    };
    const delivery = {
      mode: "local-only" as const,
      allowanceOffers: [
        {
          card: card.id,
          offer: "offer-1",
          action: "yes",
          covers: "Run the check",
          when: [{ question: "permission", values: ["allow"] }],
        },
      ],
    };
    expect(cardOfferConsents(card, delivery)).toBeUndefined();
  });
  it("returns an empty list for a card with no approval", () => {
    const card = { ...integrationApprovalCard(draft), actions: [], id: "note" };
    expect(cardOfferConsents(card, { mode: "local-only", writeAsks: [] })).toEqual([]);
  });
});

describe("host-held integration asks in the card service", () => {
  it.each([1, 2])("keeps metadata unavailable for %i recorded call(s)", (count) => {
    const h = setup(fakeCrewmate());
    const cardId = h.supervisor.integrationAsks.askIntegrationForFirstmate(draft);
    if (count === 2) {
      expect(
        h.supervisor.integrationAsks.askIntegrationForFirstmate({ ...draft, id: "draft-two" }),
      ).toBe(cardId);
    }
    const row = h.tasks.capture.openCardTaskFor(cardId);
    expect(row?.delivery?.writeAsks).toHaveLength(count);
    expect(h.supervisor.cards.snapshot().find((card) => card.id === cardId)).not.toHaveProperty(
      "consents",
    );
  });
});
