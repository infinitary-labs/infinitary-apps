# The first mate is told which reports a Stop hook did not check

The outside request to run a person's Claude Code `Stop` hooks before a crewmate reports finished, hands work to review or shows an outcome card, on every model (issue #2112), as its approved plan narrows it.

The `hooks` catalog line now says a hook may also run before a crewmate finishes (event `Stop`), and that its refusal holds the finished report, hand-off to review or outcome card.
Two sentences that said why a report handed no version to a review now name a third reason: it left without the captain's Stop hook checking it, as a blocker and a turn's closing text do.
Both now say the builder's next finished report hands its version over, since one without a check-back alone may still be a blocker.

Their homes: the catalog line (`src/shared/crewActionsActions.ts`), the report wake (`REVIEW_NEW_HEAD_NEXT.held` in `src/core/orchestrator/reportWakes.ts`) and the crew status line (`carefulReviewStatus` in `src/core/orchestrator/carefulReview.ts`).
The prompt and every tool's description are unchanged, so the fixed context does not grow.
