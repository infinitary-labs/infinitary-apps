# Tests of the waiting batch's tip

`src/core/batches/tip.test.ts` runs real git against a bare host at the run's own priority.
It reads the tip back after a restart, forms a batch from it while another change is tried, forms one after the default branch moved, and saves the project's writes while a try is held.
It also merges a repaired batch as new commits,
starts one the moment the batch ahead merged and one after the project's branch changed,
saves an approval while the fetch after a squash merge is held,
holds the writing of the tip while a batch that forms by itself opens from it and an approval is saved,
and holds a try while a batch that forms by itself waits for it,
on a clock the test moves.
Its budget is 10 s (Mac slowest case 1.8 s, on a loaded host).

`src/core/batches/tip.carried.test.ts` runs real git in one project at the run's own priority,
on tips it writes in one `git fast-import`,
as 74 changes of which the 57th is replaced.
Its budget is 10 s (Mac slowest case 1 s, on a loaded host).
`src/core/batches/halved.test.ts`, which finds the change a clash is with, runs in memory and is a unit file.
