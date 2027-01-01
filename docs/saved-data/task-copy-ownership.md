# A task's working copy at startup

A start checks that the worktree's Git links lead both ways between the task's checkout and its intended repository.
The task's existing [copy mark and note](own-copy-note.md) identify the checkout;
plain folders and older unmarked checkouts still go through the existing rules for startup and interrupted checkouts.
If the folder holds another checkout, the app names it and stops instead of opening work there.

When app data moves with the task's copy and the old location is gone,
a retry of an unfinished start can reconnect the Git links to the same index and branch.
The original Git entry must still carry the task's mark, name its branch and point to its old copy.
A restore that changes the copy's file identity can still reconnect through that entry.
This does not change where working copies go or rewrite the saved path of an already-started task.
