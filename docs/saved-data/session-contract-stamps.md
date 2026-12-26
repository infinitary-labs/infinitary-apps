# Session contract stamps

The migration `src/core/storage/migration-steps/session-contract-stamps.ts` adds the append-only `session_contract_stamps` table,
which keeps each opened session's contract version and prompt,
instructions,
and tool SHA-256 digests (`v_sessions_v1`).
`TaskSessionStore.recordContractStamp` is its only writer,
normalizing every `session_id` through `conversationOf` so no file path or account id is stored;
rows are cleared on task deletion and D-13 purge.
There is no foreign key on `tasks(id)` so first mate seat sessions record stamps under `task_id = 'firstmate'`.
Existing databases start with an empty table and `v_sessions_v1` still exposes historical `task_sessions` rows with null digests.
Dropping `session_contract_stamps` and recreating the views reverses it.
An older build refuses the profile on its migration history (`docs/saved-data-compatibility.md`, "Before services start").
