# The budget of a finding that waits on other work

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/reviews.findingWaits.test.ts` | real git in a scratch project for each case's builder and its review, through `tests/helpers/reviewedBuilder.ts`, at the run's own priority | 5 s default (Linux slowest case 0.6 s) |
