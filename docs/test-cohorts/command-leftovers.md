# What a task's commands left running

`src/core/tasks/commandLeftovers.integration.test.ts` has a budget of 20 s, and a case that does more states its own:
35 s for the one that starts four stand-in machines,
and 25 s for the task whose commands run in a container.
Each is five times its case's fastest of three runs on a Mac, rounded up to a whole 5 s ("Budgets" in `docs/test-cohorts.md`):
3.6 s for the slowest case under the file's budget,
6.7 s for the machines and 4.5 s for the contained task.
In one run in a Linux container each took at most 4.5 s.
It runs real shells whose commands leave programs running in their process groups,
reads them with `lsof` on a Mac or `/proc` on Linux,
and starts copies of Node standing in for the virtual machines a command started.
It covers what a waiting crewmate's let-go ends of them, here and on a computer that runs work, and on Linux under the keeper.
