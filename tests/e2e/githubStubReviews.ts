import { newestReviewsOf, type StubReview } from "./githubStubTypes";

/** GitHub's review connection, including approval commit IDs only when selected. */
export function reviewAnswer(
  review: StubReview | undefined,
  head: string | undefined,
  query: string,
) {
  const counted = newestReviewsOf(review);
  return {
    data: {
      repository: {
        pullRequest: {
          headRefOid: head ?? null,
          reviewDecision: review?.decision ?? null,
          viewerCanMergeAsAdmin: review?.adminMayMerge === true,
          reviewRequests: {
            nodes: (review?.requested ?? []).map((who) => ({
              asCodeOwner: who.codeOwner === true,
              requestedReviewer: who.team
                ? { __typename: "Team", slug: who.team, organization: { login: "octo" } }
                : { __typename: "User", login: who.login },
            })),
          },
          counted,
          latestOpinionatedReviews: {
            pageInfo: { hasNextPage: false },
            nodes: !review?.approvals
              ? counted.nodes
              : [
                  ...(review?.changesBy ?? []).map((login) => ({
                    state: "CHANGES_REQUESTED",
                    author: { login },
                  })),
                  ...(review?.approvals ?? []).map(({ login, oid }) => ({
                    state: "APPROVED",
                    author: { login },
                    ...(query.includes("commit { oid }") ? { commit: oid ? { oid } : null } : {}),
                  })),
                ],
          },
        },
      },
    },
  };
}
