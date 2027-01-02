# The budget of the panels backup's tests

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/backup/service.test.ts` | real git and local bare repositories, at the run's own priority | 35 s (about 7 s for its slowest cases, a stalled push) |
