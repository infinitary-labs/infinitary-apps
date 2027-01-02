# The home's branch crossing to another computer

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/placed/placedLandingBranch.test.ts` | real git on both sides of a placed task's working copy, at the run's own priority: the home's branch crossing to a clone whose origin is behind it, at a start, a review's start, a move and a conflict, with a working copy in a container's own clone, and with Git LFS where it is installed | 25 s, as `placedLocalProject.test.ts` (Mac slowest case 4.5 s alone) |
