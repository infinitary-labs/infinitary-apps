# Pull request push ownership

`task_permissions.opened_push_heads_json` keeps the source repository and head branch of a pull request the task explicitly opens or attaches through the app.
The migration leaves existing rows empty; an older explicit publication record can still supply an exact source if it has one.
The next review selection preserves those legacy sources before replacing the review history.
A review or check read grants no new source.
The migration guard refuses an older build before it can write to the migrated record.
