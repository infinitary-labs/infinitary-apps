# The budget of the test of the app in front on a Mac

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/main/host/darwinFront.integration.test.ts` | the app in front as AppKit reads it, and `osascript` asked for the test's own process, which is no app, so nothing moves; runs on a Mac only | 5 s default |
