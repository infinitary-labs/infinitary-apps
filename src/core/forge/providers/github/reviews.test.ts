import { describe, expect, it } from "vitest";
import { offeredStaleApprovals } from "../../../orchestrator/pullReviews";
import { reviewOfAnswer } from "./reviews";

const head = "96c639ed2070d9488d68382db34e63b58afc18e7";
const earlier = "6808758448a4e4342ae267bf86c25cc354e4fb0a";
const number = 42;

function answer(commits: readonly (string | null)[], headRefOid = head, hasNextPage = false) {
  return {
    data: {
      repository: {
        pullRequest: {
          headRefOid,
          reviewDecision: "APPROVED",
          latestOpinionatedReviews: {
            pageInfo: { hasNextPage },
            nodes: commits.map((oid) => ({ state: "APPROVED", commit: oid ? { oid } : null })),
          },
        },
      },
    },
  };
}

function warning(response: ReturnType<typeof answer>, offer = { headSha: head, prNumber: number }) {
  return offeredStaleApprovals({
    ...offer,
    pullReview: { ...reviewOfAnswer(response, "GitHub", number, head), number, head, at: 1 },
  });
}

describe("GitHub approvals on the merge card (#3334)", () => {
  it("warns only when all approval commits are known and older, for all lists of up to four approvals", () => {
    const samples = [earlier, head, null] as const;
    for (let count = 0; count <= 4; count++) {
      for (let arrangement = 0; arrangement < samples.length ** count; arrangement++) {
        const commits = Array.from(
          { length: count },
          (_, index) =>
            samples[Math.floor(arrangement / samples.length ** index) % samples.length] ?? null,
        );
        // Zero is the all-older arrangement; any other digit changes or hides an approval's commit.
        expect(warning(answer(commits)), JSON.stringify(commits)).toBe(
          count > 0 && arrangement === 0,
        );
      }
    }
  });

  it("does not use partial reads, a head that changed between reads, or another card's review", () => {
    expect(warning(answer([earlier], head, true))).toBe(false);
    expect(warning(answer([earlier], earlier))).toBe(false);
    expect(warning(answer([earlier]), { headSha: earlier, prNumber: number })).toBe(false);
    expect(warning(answer([earlier]), { headSha: head, prNumber: 43 })).toBe(false);
  });
});
