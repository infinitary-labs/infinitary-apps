# Which slowed tasks wake their crewmate

When Linux slows the crew's programs at their shared memory ceiling, every task whose programs stalled is reported,
and most of them can hold almost nothing (#2950).
The home decides who is woken (`CrewMemoryNotices`, `src/core/placed/crewMemoryNotices.ts`):

- **Each stretch of slowing writes one Activity line on its task**, so the pressure stays visible whether or not anyone is woken.
- **A stopped or refused program skips both limits below**: its wake is queued at once, whatever its size and however recently its crewmate was told of slowing.
- **Slowing makes a task eligible for a wake only when its programs together hold the size limit or more**:
  1 GiB or a quarter of the shared ceiling in the task's report, whichever is smaller (`reachesSlowedWake`, `src/shared/load.ts`).
  What they hold is the task group's `memory.current`, which includes file cache.
  With a ceiling of 4 GiB or more the limit is 1 GiB.
  A computer with 2 GiB of memory has a ceiling of 0.5 GiB, where no task can hold 1 GiB, so there the limit is 128 MiB.
- **An eligible task is woken at most once an hour** (`SLOWED_WAKE_EVERY_MS`), whichever computers slowed it.
  A report below the size limit does not use up the hour, and neither does a wake its lane refused: the hour's mark is saved in the transaction that queues the wake.

A large report is judged once: whether it woke its task or was held back is kept, so a restarted home that reads the report again wakes nobody for it.
The task's next stretch is a new report, and a stretch that goes on sends no reminder.

The hour is counted on the home computer's uptime, so changing the clock moves nothing.
Uptimes are compared only within one run of the app, since another run's may come from another clock, even on one machine.
After the app restarts, there or on another computer, a task's earlier wake counts as sent at that start.
So its next wake never comes early, but each restart begins that hour again, and restarts less than an hour apart keep holding back its slowdown wakes.
A task not woken before is told at once, and stops and refusals wait for no hour.

A task is reported once for each stretch of slowing.
When a stretch that began below the size limit reaches it, the computer's watch reports it once more under the same id (`CrewMemory`, `src/core/placed/crewMemory.ts`).
That makes the task eligible, still subject to the hour, and adds no second Activity line.
An older version on the slowed computer sends no such report, and an older home ignores it.

One reading carries at most 200 events, and stopped programs come before slowing when there are more.

When many tasks below the size limit fill the ceiling together, none of them is woken: each has its Activity line, and a stop still queues its wake at once.
