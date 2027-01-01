# A stop keeps its command's group

A stops `add` marks the task's process group that the launcher runs in, which the launcher's own process number names (`keepStoppedGroup`, `src/core/placed/shellGroups.ts`).
The launcher sends its own process number with every request, Windows' own under Git Bash.
While that stop stays registered, what that command leaves running lasts through a waiting Claude crewmate's let-go (`docs/leftover-programs.md`, "When a waiting crewmate's client lets go").
The task's close still runs the stop (`docs/leftover-programs.md`, "At the close").
A number that names a program in another task's group, or in no group a shell led, marks nothing, and neither does an `add` the command refuses.
A `drop` of the stop takes its mark back, so the group keeps its programs only while one of its stops stays registered.
A shell that later takes the same group number starts unmarked.
`channel.stops.test.ts` holds a stops `add` from a command run through the crew shell program marking that command's group until its stop is dropped, and a refused one marking none.
`shellGroups.test.ts` holds that mark only for its own task's group, and a new group under that number unmarked.
