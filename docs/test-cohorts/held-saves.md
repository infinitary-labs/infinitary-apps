# The budgets of the held save tests

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/storage/sessionSaveThread.integration.test.ts` | the session save thread on real files, one of them held by a real shell on a named pipe (`tests/helpers/heldFile.ts`) | 5 s default (Mac slowest case 0.08 s) |
| `src/core/pi/sessionSaves.integration.test.ts` | the real Pi runtime over a stub API on loopback, its session file held by a real shell on a named pipe (`tests/helpers/heldFile.ts`) | 5 s default (Mac slowest case 0.27 s) |
