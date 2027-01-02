# The budgets of the checks on a task's own temporary folder

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/secrets/taskTemp.integration.test.ts` | `/bin/sh` scripts run through the Secrets owner and a work computer's command, for two tasks each (Mac and Linux only) | 60 s |
| `src/core/tasks/taskTempEnv.integration.test.ts` | local sockets, a symlink under a scratch HOME, and the removal of a task's folder and of a computer's (Mac and Linux only) | 5 s default |
