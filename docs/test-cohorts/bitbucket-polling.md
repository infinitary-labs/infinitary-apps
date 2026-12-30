# The budget of the count of Bitbucket's watch calls

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/core.bitbucketPolling.integration.test.ts` | the whole core with a Bitbucket sign-in on a stood-in API that counts its calls, and real git at the run's own priority for a merge | 60 s on each case's boot and its hours of looks; 120 s on thirty pull requests |
