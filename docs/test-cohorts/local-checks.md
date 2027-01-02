# A project's local checks

`src/core/orchestrator/localCheckRuns.git.test.ts` keeps vitest's 5 s default (Linux slowest case 0.17 s).
It runs real git and real `node` commands in a throwaway working copy:
a project's local checks run in order at the committed head,
the refusals,
the call answering at once with a second run refused while one goes on,
the run's end told as a background job's end,
a task's stop and the app's quit ending a running check and the program it started, recording nothing,
and a check ending when its own command exits though a program it left holds its output open ([project-files.md](../project-files.md),
"Local checks").
