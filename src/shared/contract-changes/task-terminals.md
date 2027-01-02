A window opens a terminal in a task's working copy with `inf:terminal:open-task`, which names the task and never a folder; the home finds the working copy, and answers `noCopy` for a task that has none now.
A home from before this refuses the request, so a view asks it only of a home that lists this change, and otherwise opens its terminals as before.
`inf:terminal:list` and the events `terminal_opened` and `terminal_ended` name the terminal's `task`, a place in `inf:terminal:places` lists `tasks`, and a task's detail says its `workingCopy`; an older view ignores each.
The event `task_terminals_ended` is an Activity line: a task closed or moved to another computer, and how many of its terminals ended with it; a view ignores an event type it does not know.
