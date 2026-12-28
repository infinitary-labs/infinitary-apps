# Working copies in a folder the person chose

`src/core/workspace/chosenCopies.integration.test.ts` runs real git on throwaway projects whose working copies move to a chosen folder,
are used again there and come home when their task closes,
with folders put in their place between the check and the rename.
Its budget is 15 s a test (Mac slowest case 1 s).

`src/core/orchestrator/copyWait.git.test.ts` runs real git through the crew harness, at the run's own priority,
for a task whose copy in a chosen folder was replaced or taken away: reopened, between two turns, while it reads and at a move.
Its budget is 30 s a test (Mac slowest case 1.7 s, the move).
