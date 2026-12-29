# The budget of the Azure Repos git route check

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/azureGitRoute.integration.test.ts` | real git reading the route settings the app writes for each Azure Repos address spelling, in a scratch folder | 30 s per case |
