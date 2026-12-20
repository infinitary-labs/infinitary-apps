import { describe, expect, it } from "vitest";
import { ASKED_LIFE_MS, noteAskedCard, takeAskedCard } from "./notifiedCard";

// Intent: a click on the glance's pop or row names the card the overlay shows (docs/glance.md, "A click").
describe("the card a click on the glance asked for", () => {
  it("is taken once by the page that starts for it", () => {
    noteAskedCard("card-1", 1000);
    expect(takeAskedCard(1500)).toBe("card-1");
    expect(takeAskedCard(1600)).toBeNull();
  });

  it("is forgotten when no page started for it in time, so a later key press opens by the usual rule", () => {
    noteAskedCard("card-1", 1000);
    expect(takeAskedCard(1000 + ASKED_LIFE_MS + 1)).toBeNull();
  });

  it("is replaced by a newer ask", () => {
    noteAskedCard("card-1", 1000);
    noteAskedCard("card-2", 1100);
    expect(takeAskedCard(1200)).toBe("card-2");
  });
});
