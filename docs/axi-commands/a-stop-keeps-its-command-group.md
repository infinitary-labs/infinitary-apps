# A stop keeps its command's group

A stops `add` marks the task's process group that the launcher runs in, which the launcher's own process number names (`keepStoppedGroup`, `src/core/placed/shellGroups.ts`).
While that stop stays registered, what that command leaves running lasts through a waiting Claude crewmate's let-go (`docs/leftover-programs.md`, "When a waiting crewmate's client lets go").
The task's close still runs the stop and ends what is left,
unless another task carries the work on:
then the close hands the stop and the group to that task,
whose own close does so (`ShellGroups.handOn`;
`docs/leftover-programs.md`,
"A task carried on by another").
A number that names a program in another task's group, or in no group a shell led, marks nothing, and neither does an `add` the command refuses.
A `drop` of the stop takes its mark back, so the group keeps its programs only while one of its stops stays registered.
A shell that later takes the same group number starts unmarked.
