import * as m from "@shared/i18n/messages.generated";
import type { PhonePushGlance } from "@shared/phonePush";
import { describe, expect, it } from "vitest";
import { glanceView } from "./view";

// The maintainer's plan for the Notch, points 3 and 5: the working and waiting
// counts, the cards waiting (what each asks, and its project) and the working tasks.
const glance: PhonePushGlance = {
  at: 1_797_700_000_000,
  // Tasks that wait on you: not what the waiting count shows.
  waiting: 1,
  working: 3,
  // Cards on the open stack: what the waiting count and the list's cards come from.
  open: 7,
  cards: [
    { id: "card-1", title: "Which harbour first?", ask: "decision", project: "Harbour" },
    { id: "card-2", title: "Ship the lighthouse", ask: "merge" },
    { id: "card-3", title: "Release notes are ready", ask: "note", project: "Docs" },
  ],
  tasks: [{ id: "task-1", key: "HAR-4", title: "Chart the harbour" }],
};

describe("glanceView", () => {
  it("counts the crew working and the open cards, and lists the rows with each card's ask and project", () => {
    const view = glanceView(glance, undefined, false, false);
    expect(view.working).toBe("3");
    expect(view.waiting).toBe("7");
    expect(view.cards.map((card) => [card.id, card.ask, card.project])).toEqual([
      ["card-1", m.uiCardKindDecision(), "Harbour"],
      ["card-2", m.noticeReadyToMerge(), ""],
      ["card-3", m.uiCardKindNote(), "Docs"],
    ]);
    expect(view.tasks).toEqual([{ id: "task-1", key: "HAR-4", title: "Chart the harbour" }]);
    expect(view.pop).toBe(null);
  });

  it("carries the pop's words, and says how many more wait only when some do", () => {
    const pop = {
      seq: 4,
      cardId: "card-9",
      title: "Pick a name",
      body: "The notification's own words",
    };
    expect(glanceView(glance, { pop, more: 0 }, false, false).pop).toEqual({
      n: "4",
      id: "card-9",
      from: "",
      title: "Pick a name",
      body: "The notification's own words",
      more: "",
    });
    expect(glanceView(glance, { pop, more: 2 }, false, false).pop?.more).toBe(
      m.glanceMore({ count: "2" }),
    );
  });

  it("passes whether the pointer holds the pop and whether the language runs right to left", () => {
    const view = glanceView(glance, undefined, true, true);
    expect(view.held).toBe(true);
    expect(view.rtl).toBe(true);
  });

  // Review of the Notch change, items 3 and 7: the first mate's name leads, and the words the glance draws
  // pass `outsideWords` like a system notification's (docs/private-details.md, "Words the system draws").
  it("names the first mate a pop is from and hides personal details in every title and line", () => {
    const pop = {
      seq: 5,
      cardId: "card-9",
      title: "Decision",
      subtitle: "Harbour crew",
      body: "Write to ada@example.com",
    };
    const view = glanceView(
      {
        ...glance,
        cards: [{ id: "c", title: "Mail ada@example.com", ask: "note", project: "Docs" }],
        tasks: [{ id: "t", key: "HAR-4", title: "Call from 10.0.0.12" }],
      },
      { pop, more: 0 },
      false,
      false,
    );
    expect(view.pop?.from).toBe("Harbour crew");
    expect(view.pop?.body).not.toContain("ada@example.com");
    expect(view.cards[0]?.title).not.toContain("ada@example.com");
    expect(view.tasks[0]?.title).not.toContain("10.0.0.12");
  });
});
