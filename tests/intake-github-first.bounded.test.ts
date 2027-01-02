/**
 * Who tries an outside bug, over every order of events (docs/outside-intake.md, "Who tries a bug").
 * The rule is the maintainer's choice of January 1, 2027: GitHub goes first and the crew tries only
 * what GitHub cannot take or did not reproduce; so no high priority bug is left untried, and none is
 * tried in both places at once. The search is tests/helpers/githubFirst.ts.
 */

import { describe, expect, it } from "vitest";
import { type BUGS, everyOrder } from "./helpers/githubFirst";

/** An hour past the 12 after which the crew has every bug GitHub did not reproduce. */
const HOURS = 13;

describe("every order of hand-offs, lab runs, tries, pauses and rounds over one bug", () => {
  it.each<[keyof typeof BUGS, boolean]>([
    ["plain", false],
    ["plain", true],
    ["phone", false],
    ["noVersion", false],
    ["noSteps", false],
    ["unread", false],
  ])(
    "tries a %s bug in one place at a time and leaves none untried; a step already filed: %s",
    (bug, filed) => {
      const { moves, problems } = everyOrder({ bug, filed, hours: HOURS });
      expect([...problems].map(([rule, order]) => `${rule}: ${order.join(" > ")}`)).toEqual([]);
      // A search that stopped at once would find no problem either.
      expect(moves).toBeGreaterThan(bug === "plain" ? 1_000_000 : 50_000);
    },
    180_000,
  );
});
