# The budget of the check on a branch read over a dropped connection

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/combine.dropped.bounded.test.ts` | real git against a bare host: every set of dropped calls among the first three, for a branch at its approved version, moved or gone, for a change of the project and an outside pull request, at the run's own priority | 60 s per test (Mac slowest 4.9 s) |
