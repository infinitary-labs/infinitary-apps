import { withAppDecline } from "@shared/cardDecline";
import type { Card } from "@shared/cards";
import { inLanguage } from "@shared/i18n/current";
import { cardWordsMark, said, wordedCardText } from "@shared/i18n/said";
import { describe, expect, it } from "vitest";
import { settleCardFacts } from "./settleCardFacts";

describe("held merge shortcut (issue #467)", () => {
  it("keeps Discard out of the primary position while Merge is held", () => {
    const card: Card = {
      id: "card-ready",
      taskId: "work",
      author: "crewmate",
      priority: 30,
      title: "The change is ready",
      meta: "crewmate",
      body: "<p>The change is ready.</p>",
      status: "ready",
      createdAt: 1,
      actions: [
        {
          id: "discard",
          label: "Discard",
          variant: "danger",
          effect: { kind: "settle", mode: "discard" },
        },
        { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
      ],
    };
    const held = withAppDecline(
      settleCardFacts(card, {
        facts: () => undefined,
        othersOpen: () => false,
        behind: () => ({ why: "pushed" }),
      }),
    );
    expect(held.actions.some((action) => action.effect?.kind === "merge")).toBe(false);
    expect(held.actions.find((action) => action.default)).toMatchObject({
      id: "defer-merge-until-current",
      effect: { kind: "host", op: "keep-delivery" },
    });
    expect(held.actions.some((action) => action.declines)).toBe(false);
  });

  it("keeps existing card labels translatable while adding the held action", () => {
    const card: Card = {
      id: "card-ready",
      taskId: "work",
      author: "crewmate",
      priority: 30,
      title: "The change is ready",
      meta: "crewmate",
      body: `${cardWordsMark([said("mergeDiscardCancel")])}<p>The change is ready.</p>`,
      status: "ready",
      createdAt: 1,
      actions: [
        { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
      ],
    };
    const held = settleCardFacts(card, {
      facts: () => undefined,
      othersOpen: () => false,
      behind: () => ({ why: "pushed" }),
    });
    expect(inLanguage("de", () => wordedCardText("Cancel", held.body))).toBe("Abbrechen");
    expect(inLanguage("de", () => wordedCardText("Show when up to date", held.body))).toBe(
      "Bei aktuellem Stand anzeigen",
    );
  });
});
