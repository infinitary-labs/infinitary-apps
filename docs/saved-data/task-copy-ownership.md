# A task's linked working copy

The `infinitary-copy.json` mark lives in the linked copy's Git entry, not in the working files or the task database.
It records the task and the real paths of the copy and the app data folder that owns it.
Its absence is compatible with a task's older, unmarked worktree in the managed folder or a worktree re-linked to the home during handover.
A review can also reuse its recorded folder outside those locations when Git links it to the intended repository and the branch belongs to the same task.
An existing unreadable or mismatched mark does not count as absent.
A retry after a task moves to another project can save and remove its old copy only when the old branch explicitly names the task and the copy's ownership checks pass.
A backup restored to the same paths still matches its mark once the Git links are intact.
If the app data folder moves or is restored at a new path, a task that did not finish starting can retry at the new path.
If the marked copy is in the corresponding managed folder, the app repairs its Git links and renews its mark.
It does this only when the old data folder is gone and the task, repository, Git entry and branch agree.
A task that already finished starting still looks for its copy at the old path saved in its record.
The app does not rewrite that path, even if it repairs the copy's Git links.
Before pruning, the workspace reconnects the project's other eligible copies as well.
Pruning leaves unresolved moved entries and their Git indexes alone without delaying cleanup of other entries.
If a task's folder did not come with the app data, a start can release its own stale entry and reuse its existing branch.
Discarding the missing copy can also release that entry before deleting the leftover branch.
Other copies are left untouched.
A mark in the default folder is ordinary ownership, not evidence of an interrupted move.
[The one-time data-folder move](../saved-data-compatibility.md#the-one-time-move) applies only to the predecessor's folders, whose builds do not write these marks.
