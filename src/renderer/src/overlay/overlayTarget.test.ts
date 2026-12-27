import { describe, expect, it } from "vitest";
import { AskedCard, overlayTarget, reachableCard } from "./overlayTarget";

// Intent: INF-7063's plan, "Find the card": the last notified card that is
// still eligible, otherwise the next eligible decision, then the current
// stack entry; an empty stack shows nothing.

const decision = (id: string) => ({ id, actions: [{ id: "go" }] });
const note = (id: string) => ({ id, actions: [] });

describe("overlayTarget", () => {
  it("shows the notified card while it is on the stack and asks for a choice", () => {
    const stack = [decision("first"), decision("notified")];
    expect(overlayTarget(stack, "first", "notified")).toBe("notified");
  });

  it("passes over a notified card that left the stack, or no longer asks", () => {
    expect(overlayTarget([note("notified"), decision("next")], "notified", "notified")).toBe(
      "next",
    );
    expect(overlayTarget([decision("next")], "next", "gone")).toBe("next");
  });

  it("shows the first decision before the card the stack shows now", () => {
    expect(overlayTarget([note("shown"), decision("asks")], "shown", null)).toBe("asks");
  });

  it("shows the card the stack shows when none asks", () => {
    expect(overlayTarget([note("a"), note("shown")], "shown", null)).toBe("shown");
    expect(overlayTarget([note("a"), note("b")], undefined, null)).toBe("a");
  });

  it("shows nothing when the stack is empty", () => {
    expect(overlayTarget([], undefined, "notified")).toBeNull();
  });
});

describe("a card a click on the glance asked for", () => {
  const stack = [
    { id: "decision", actions: [{}] },
    { id: "note", actions: [] },
  ];
  it("shows even when it only informs and a decision waits ahead of it", () => {
    expect(overlayTarget(stack, "decision", null, "note")).toBe("note");
  });
  it("wins over the card the newest notification was about", () => {
    expect(overlayTarget(stack, undefined, "decision", "note")).toBe("note");
  });
  it("falls back to the usual rule when it is no longer on the stack", () => {
    expect(overlayTarget(stack, undefined, null, "gone")).toBe("decision");
  });
});

describe("the card a click asked for while the overlay's page starts", () => {
  const on =
    (...ids: string[]) =>
    (id: string) =>
      ids.includes(id);
  it("shows the newer click, not the older card the first read returned", () => {
    const asked = new AskedCard();
    asked.ask("card-b");
    expect(asked.start("card-a", on("card-a", "card-b"))).toBe("card-b");
    expect(asked.due(on("card-a", "card-b"))).toBeNull();
  });
  it("holds a click whose card has not reached the stack, and brings it forward once it has, once", () => {
    const asked = new AskedCard();
    expect(asked.start(null, on("card-a"))).toBeNull();
    asked.ask("card-late");
    expect(asked.due(on("card-a"))).toBeNull();
    expect(asked.due(on("card-a", "card-late"))).toBe("card-late");
    expect(asked.due(on("card-a", "card-late"))).toBeNull();
  });
  it("brings nothing forward before the page has started, then waits for the card the first read named", () => {
    const asked = new AskedCard();
    asked.ask("card-b");
    expect(asked.due(on("card-b"))).toBeNull();
    expect(asked.start("card-a", on("card-a"))).toBe("card-b");
    expect(asked.due(on("card-a", "card-b"))).toBe("card-b");
  });
});

describe("a card a click asked for that the project focus holds back (docs/project-focus.md, plan point 8)", () => {
  const stack = [{ id: "card-shown" }];

  it("is reachable though it is not on the stack, so it is shown and not waited for", () => {
    expect(reachableCard(stack, ["card-held"], "card-held")).toBe(true);
    expect(reachableCard(stack, [], "card-held")).toBe(false);
    expect(reachableCard(stack, ["card-held"], "card-shown")).toBe(true);
  });

  it("is not dropped by the asked card at start when it is held back", () => {
    const asked = new AskedCard();
    const onStack = (id: string) => reachableCard(stack, ["card-held"], id);
    expect(asked.start("card-held", onStack)).toBe("card-held");
    expect(asked.due(onStack)).toBeNull();
  });
});
