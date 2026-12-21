# Pull request push ownership

`task_permissions.opened_push_heads_json` keeps the source repository and head branch of a pull request the task explicitly opens or attaches through the app.
The migration leaves existing rows empty; an older explicit publication record can still supply an exact source if it has one.
The next review selection preserves those legacy sources before replacing the review history.
An ordinary check read grants no source.
A prepared review keeps the host's decision on maintainer edits in `merge_reviews_json`; its newest decision controls writes to that exact source branch in the fork.
The migration guard refuses an older build before it can write to the migrated record.
