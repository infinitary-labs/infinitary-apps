# The budgets of the checks on a change's own work

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/ownWork.property.test.ts` | real git against a bare host: twenty seeded histories of sixteen steps, each batch combined twice, at the run's own priority | 120 s per history |
| `src/core/batches/lineWork.test.ts` | real git against a bare host: a line saved before the record, over four combines, at the run's own priority | 30 s per test |
| `src/core/orchestrator/ownWork.test.ts` | real git against a bare host: up to eight offers through the app's task record, at the run's own priority | 30 s per test |
