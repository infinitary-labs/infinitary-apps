# A finishing step waits for its Stop hook

A finishing step that may run a Stop hook first (`BoundTool.waits`; [hooks](../hooks.md)) is the exception to `docs/axi-commands.md`, "A shell's limit": it is never kept for the next command.
Its command, its process and its shell wait until it answers, past every limit that section names, and the task's other commands run beside it.
The launcher sets no time limit on the three commands that hold such a step: `infinitary-task-axi`, `infinitary-card-axi` and `infinitary-change-axi`.
The app still stops their other verbs at one minute.
When its shell, its process or the turn that ran it ends first, the hook stops and nothing is sent.
