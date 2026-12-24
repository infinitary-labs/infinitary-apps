# The budget of the check on a change's earlier files in a batch

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/combine.ownEarlier.bounded.test.ts` | real git against a bare host: every route a change approved again on the batch version that carried its earlier version takes to a combine, against what it does with that version's files, over six batches, at the run's own priority | 200 s per batch (Mac slowest 30 s, under generated files) |
