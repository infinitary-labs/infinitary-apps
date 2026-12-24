# The merge review tests' cohort

`src/core/orchestrator/mergeReviews.contributor.test.ts` and `src/core/orchestrator/mergeReviews.skipRules.test.ts` are in the integration cohort,
as `mergeReviews.test.ts` beside them is:
each makes a real `git init` per project.
Both keep the 5 s default budget;
on a Mac their slowest case takes at most 0.6 s.
