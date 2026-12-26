# Answers kept for conversations that ended

`src/core/homeMove/endedAnswers.bounded.test.ts` has a budget of 20 s.
It is a unit test that runs no program, and each case walks up to 146 orders of events over real folders, with each kept answer synced to disk.

The two cases of `src/core/placed/placedOutside.test.ts` whose task moves home have 15 s each, over that file's 10 s:
each reads a message on the other computer and then moves the task here, with git on both sides.
That alone took 5.6 to 5.8 s on a hosted Linux runner, where the file's other Google cases took 2.8 to 3.4 s.
