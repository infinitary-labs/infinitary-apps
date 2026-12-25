# A stop keeps its command's group

A stops `add` marks the task's process group that the launcher runs in, which the launcher's own process number names (`keepStoppedGroup`, `src/core/placed/shellGroups.ts`).
What that command leaves running then lasts through a waiting Claude crewmate's let-go (`docs/leftover-programs.md`, "When a waiting crewmate's client lets go").
The task's close still runs the stop and ends what is left.
A number that names a program in another task's group, or in no group a shell led, marks nothing, and neither does an `add` the command refuses.
A shell that later takes the same group number starts unmarked.
