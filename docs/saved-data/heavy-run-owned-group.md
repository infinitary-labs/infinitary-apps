# A heavy run's owned group

A hold in `load/holds.json` keeps `owned` when the process table showed its process group to be its task's as it joined the line (`docs/heavy-runs.md`, "Whose group it is").
It is additive: a build from before it ignores the field, and drops it as it next saves the holds.
A hold without it was saved by such a build; the line takes its verified launch as the same proof, and otherwise keeps its reservation but never signals its group.
A saved hold on process group 1 is dropped as the app opens, whatever else it holds.
