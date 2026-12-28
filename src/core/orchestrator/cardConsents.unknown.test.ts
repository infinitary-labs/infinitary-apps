import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { setup as setupCards } from "../../../tests/helpers/cardServiceHarness";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";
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

describe("approval metadata on the card service", () => {
  it("sends an empty list for a taskless first mate note", () => {
    const h = setupCards();
    const cards = h.make();
    const id = cards.addFirstmateCard({
      id: "status-note",
      title: "The check finished",
      body: "<p>The check passed.</p>",
      actions: [],
    });
    expect(cards.snapshot().find((card) => card.id === id)?.consents).toEqual([]);
  });
  it("omits metadata for a task's Secrets approval", () => {
    const h = setupCards();
    seedTask(h.tasks, { id: "check", title: "Check the sign-in", status: "running" });
    const cards = h.make();
    cards.put({
      id: "secret-approval",
      taskId: "check",
      author: "host",
      priority: 1,
      title: "Allow the check?",
      meta: "Check the sign-in",
      body: "<p>The check uses the saved sign-in.</p>",
      actions: [
        {
          id: "allow",
          label: "Allow",
          effect: { kind: "host", op: "secrets-decision", arg: "allow" },
        },
      ],
      status: "ready",
      createdAt: 1,
    });
    expect(cards.snapshot().find((card) => card.id === "secret-approval")).not.toHaveProperty(
      "consents",
    );
  });
});
