# A gone shell group is forgotten

While the app keeps any crewmate shell's group, it checks each one every 5 seconds with signal 0 to the group, and forgets one that is gone (`ShellGroups`, `src/core/placed/shellGroups.ts`).
An emptied group never refills, so its task needs it no longer, and the system may give its number to anyone's new group.
`jobManager.test.ts` holds a command's group forgotten once nothing in it runs, and kept while a program it left still runs.
