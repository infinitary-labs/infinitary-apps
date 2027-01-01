# The budgets of a crewmate's message hooks

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/hooks/messageHooks.test.ts` | the real system shell runs a crewmate's message hooks on Claude Code's input, one stopped mid-run, around a stand-in session | 5 s default (Linux slowest case 0.6 s) |
| `src/core/hooks/messageHooks.bounded.test.ts` | the real system shell runs every way a message hook ends, one at a 1 s time limit, for every way a message reaches a crewmate on each runtime, twelve at a time | 30 s (Linux fastest 5.3 s) |
| `src/core/orchestrator/crewMessageHooks.test.ts` | the real system shell runs a crewmate's message hook through the crew's own turn, steer and stop paths, one left waiting on a pipe until the turn's end or a stop ends it | 5 s default (Linux slowest case 0.31 s) |
