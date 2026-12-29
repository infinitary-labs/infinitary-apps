# What a task's commands left running

`src/core/tasks/commandLeftovers.integration.test.ts` has a budget of 10 s, and 40 s for a case that starts four stand-in machines.
It runs real shells whose commands leave programs running in their process groups,
reads them with `lsof` on a Mac or `/proc` on Linux,
and starts copies of Node standing in for the virtual machines a command started.
It covers what a waiting crewmate's let-go and a close end of them, here and on a computer that runs work, and on Linux under the keeper; the slowest case took 6.7 s on a Mac.
