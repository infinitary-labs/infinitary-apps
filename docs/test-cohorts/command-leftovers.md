# What a task's commands left running

`src/core/tasks/commandLeftovers.integration.test.ts` has a budget of 20 s, and a case that does more states its own:
35 s for each that starts four stand-in machines,
25 s for the task whose commands run in a container,
30 s for a close here and on a computer that runs work,
and 50 s for the hand-over to the task that carries the work on.
Each is five times its case's fastest of three runs on a Mac, rounded up to a whole 5 s ("Budgets" in `docs/test-cohorts.md`):
3.5 s for the slowest case under the file's budget,
6.3 s and 6.1 s for the machines,
4.5 s for the contained task,
5.4 s for the close and 9.7 s for the hand-over.
In one run in a Linux container each took less, the hand-over 8.1 s and every other case at most 4.5 s.
It runs real shells whose commands leave programs running in their process groups,
reads them with `lsof` on a Mac or `/proc` on Linux,
and starts copies of Node standing in for the virtual machines a command started.
It covers what a waiting crewmate's let-go and a close end of them, here and on a computer that runs work, and on Linux under the keeper.
