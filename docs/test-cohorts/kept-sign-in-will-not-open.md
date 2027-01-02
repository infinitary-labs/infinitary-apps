# The budget of the kept sign-in that will not open

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/forge/unopenedSignIn.integration.test.ts` | real git asking the app's git endpoint, which refuses it before any host hears of it | 5 s default |
