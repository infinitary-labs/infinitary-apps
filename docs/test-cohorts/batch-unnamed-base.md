# The budget of the check on a change whose base no record names

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/unnamedBase.bounded.test.ts` | real git against a bare host, through the app's own wiring of batches over a fresh task record: every place a change's branch may start against every state of the other task, for a change that joins the line now and for one an earlier build saved there, at the run's own priority | 60 s per start (Mac, all five starts 87.6 s) |
