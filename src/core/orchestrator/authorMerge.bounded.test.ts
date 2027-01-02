import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/cards";
import { mergeCardRequestSchema } from "@shared/changePresentation";
import { placedCardSchema } from "@shared/workCards";
import { expect, it } from "vitest";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { authorMergeOf } from "../pi/authorMerge";
import { authorChoice } from "./authorMerge";

const permission: MergeDirection = {
  id: "repair",
  origin: "captain-turn",
  heard: { from: "turn" },
  revision: 2,
  scope: "everywhere",
  text: "Merge approved repairs rated low, or at most medium with a Careful pass.",
};
const source = {
  facts: "these-facts",
  under: "d:repair",
  max: "medium",
  review: "medium",
} as const;
const offer = {
  risk: Object.fromEntries(
    RISK_DIMENSIONS.map((key) => [key, { level: "low", why: key }]),
  ) as RiskDeclaration,
  projectMerges: false,
  directions: [permission],
  care: "reviewed" as const,
  carefulPass: true,
};
const yes = { autoMerge: true, mergeSource: source };
const bool = [true, false];

it("carries the author's yes and its citation together, and preserves an explicit no", () => {
  for (const [input, answer] of [
    [{ auto_merge: true, merge_source: source }, yes],
    [{ auto_merge: false }, { autoMerge: false }],
    [{}, { requestMergeFacts: true }],
  ] as const) {
    expect(authorMergeOf(input)).toEqual(answer);
    const card = { id: "merge-change", ...answer };
    expect(mergeCardRequestSchema.parse(card)).toEqual(card);
    const placed = { title: "Meter", body: "Updated", actions: [], ...card };
    expect(placedCardSchema.parse(placed)).toEqual(placed);
  }
});

it("checks both risk routes against every declaration and the exact review", () => {
  const levels = ["low", "medium", "high"] as const;
  for (let code = -1; code < 3 ** RISK_DIMENSIONS.length; code++) {
    const ratings = RISK_DIMENSIONS.map(
      (d, i) => [d, { level: levels[Math.floor(code / 3 ** i) % 3], why: d }] as const,
    );
    const risk = code === -1 ? undefined : (Object.fromEntries(ratings) as RiskDeclaration);
    for (const exact of bool)
      for (const careful of bool) {
        const decision = authorChoice(yes, source.facts, {
          ...offer,
          risk,
          carefulPass: exact,
          care: careful ? "reviewed" : "standard",
        });
        const expected =
          code === 0 ||
          (code > 0 && exact && careful && !ratings.some(([, r]) => r.level === "high"));
        expect(decision === "merge:d:repair", `${code} exact=${exact} careful=${careful}`).toBe(
          expected,
        );
      }
  }
});

it("only an explicit, fresh yes can use the cited permission, never a fallback past a no", () => {
  for (const autoMerge of [true, false, undefined])
    for (const fresh of bool)
      for (const heard of bool)
        for (const captain of bool)
          for (const projectMerges of bool)
            for (const start of [undefined, 1, 2])
              for (const under of ["d:repair", "d:other", "project", undefined]) {
                const d: MergeDirection = {
                  ...permission,
                  heard: heard ? permission.heard : undefined,
                  origin: captain ? "captain-turn" : "agent",
                };
                const choice = authorChoice(
                  { autoMerge, mergeSource: under ? { ...source, under } : undefined },
                  fresh ? source.facts : "different",
                  {
                    ...offer,
                    directions: [d],
                    projectMerges,
                    start: start ? { id: permission.id, revision: start } : undefined,
                  },
                );
                const authority =
                  under === "project" && projectMerges && !start
                    ? "none"
                    : under === "d:repair" && captain && heard && start !== 1
                      ? "merge:d:repair"
                      : "unsure";
                expect(choice).toBe(autoMerge && fresh ? authority : "unsure");
              }
});
