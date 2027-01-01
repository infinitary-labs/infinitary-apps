# The budget of the checks on a missing verdict held while the reviewer's job runs

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/reviews.heldNotice.test.ts` | real git in a scratch project for a reviewer's background job and each way it ends, and an app restart, at the run's own priority | 5 s default (Mac whole file 0.9 s of tests) |
