# A task's linked working copy

The `infinitary-copy.json` mark lives in the linked copy's Git entry, not in the working files or the task database.
It records the task and the real paths of the copy and the app data folder that owns it.
Its absence is compatible with a task's older, unmarked worktree in the managed folder or a worktree re-linked to the home during handover.
An existing unreadable or mismatched mark does not count as absent.
A mark in the default folder is ordinary ownership, not evidence of an interrupted move.
[The one-time data-folder move](../saved-data-compatibility.md#the-one-time-move) applies only to the predecessor's folders, whose builds do not write these marks.
