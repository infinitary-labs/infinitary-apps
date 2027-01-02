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
  asks: { "d:repair": "no" },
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

/**
 * Issue 4137: a low-risk direction merged a Careful change whose owner had also said to always ask
 * about Careful work. A merge stands only once every direction is answered for, and an ask wins over
 * any permission, the project's setting, a start setting and a passed review.
 */
it("never merges past a direction that leaves the merge to the person", () => {
  const low: MergeDirection = { ...permission, id: "low", text: "Merge low-risk changes." };
  const words: MergeDirection = { ...permission, id: "words", text: "Ask about Careful work." };
  const readings = ["no", "careful", "yes", undefined] as const;
  for (const care of ["quick", "standard", "reviewed"] as const)
    for (const carefulPass of bool)
      for (const review of ["always", "medium", "none"] as const)
        for (const heard of bool)
          for (const projectMerges of bool)
            for (const start of [undefined, { id: low.id, revision: low.revision }])
              for (const under of ["d:low", "d:words", "project"])
                for (const own of readings)
                  for (const other of readings)
                    for (const order of bool) {
                      const second = { ...words, heard: heard ? words.heard : undefined };
                      const choice = authorChoice(
                        {
                          autoMerge: true,
                          mergeSource: {
                            ...source,
                            under,
                            review,
                            asks: {
                              ...(own ? { "d:low": own } : {}),
                              ...(other ? { "d:words": other } : {}),
                            },
                          },
                        },
                        source.facts,
                        {
                          ...offer,
                          directions: order ? [low, second] : [second, low],
                          projectMerges,
                          start,
                          care,
                          carefulPass,
                        },
                      );
                      const name = JSON.stringify({
                        care,
                        carefulPass,
                        review,
                        heard,
                        projectMerges,
                        start,
                        under,
                        own,
                        other,
                      });
                      const asking = [
                        ...(own === "yes" || (own === "careful" && care === "reviewed")
                          ? ["ask:d:low"]
                          : []),
                        ...(other === "yes" || (other === "careful" && care === "reviewed")
                          ? ["ask:d:words"]
                          : []),
                      ];
                      if (asking.length) {
                        expect(asking, name).toContain(choice);
                        continue;
                      }
                      const permitted =
                        under === "project"
                          ? projectMerges && !start
                          : under === "d:low" || (heard && !start);
                      const reviewed = review !== "always" || (carefulPass && care === "reviewed");
                      const merge = under === "project" ? "none" : `merge:${under}`;
                      expect(choice, name).toBe(
                        own && other && permitted && reviewed ? merge : "unsure",
                      );
                    }
});
