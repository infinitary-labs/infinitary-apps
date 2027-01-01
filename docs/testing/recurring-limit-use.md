# Repeated use of test time limits

The daily `test-times` workflow also reads the timing artifacts of the last three passed merge batches.
It names a Vitest test by file and full name when a passing run uses strictly more than 45% of its limit in at least two distinct batches.
A batch with incomplete timings contributes no reading and is not replaced with an older batch.
The workflow keeps one `batch-limit-use` artifact with every named test and its readings.
The `test-times` failure automation uses that artifact to open or update one recurring test-limit task,
not a task per test;
its existing timing-record refresh still uses the separate `test-times` artifact.
Nothing waits on this report, and it does not change the 85% check on edited tests.

The report shows tests that repeatedly leave little headroom, not a machine that suddenly stalls.
Before four recent timeout failures, the prior passed batch measured two of the tests at 49%, one at 15%, and one at 32%.
Only the two at 49% even cleared the daily line that day, and a single reading does not trigger a report.
Remove avoidable work first; for necessary work use the [measured budget rule](../test-cohorts.md#budgets), without weakening assertions or skipping tests.

Case budgets from the daily batch timing readings, sized to the fastest kept Linux reading of each case:

| Case | Work | Budget |
| --- | --- | --- |
| Connection pacing after a fast spell | Three full card lists then one throttled list over a live connection (3.11 s) | 20 s |
| Package update after the worker restarts without a release version | Two real loopback connections and a save handoff (5.14 and 5.18 s) | 30 s each |
| Joined Ubuntu worker address and install handoff | Real SSH transport, upgrade and saved-work handoff (6.92 and 6.94 s) | 35 s each |
| Homebrew cask upgrade outliving the app | A Node child and stand-in brew that ends it (4.85 s) | 25 s |
| Moves sharing room with running work | Every sequence of five events on the real placement sweep and load line, including persisted readings (55.23 s) | 280 s |
| Registry picture takedown | Three runs of the workflow's command against the registry stand-in (14.96 s) | 75 s |
| E2B size template reuse | Builds and deletes templates through the provider stand-in (2.63 s) | 15 s |
| Browser card answer and block copy | Chromium with the real card runtime (9.29 and 9.08 s) | 50 s each |
| Browser cursor trust, summary tags and crewmate scroll | Chromium with the real card and window runtimes (7.92, 7.70 and 7.97 s) | 40 s each |
| Browser diagram text selection | Chromium with a rendered diagram (8.32 s) | 45 s |
