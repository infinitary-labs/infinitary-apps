# Inbox `note` receipts and deleted request IDs

`infinitary-axi note` now includes `at` (the ISO-8601 timestamp when the event was first recorded) on every receipt,
both when newly recorded (`recorded: true`) and when deduplicated (`duplicate: true`).
A duplicate match checks `events.jsonl` first and then `userData/integrations/inbox-request-ids.jsonl` by the SHA-256 hex digest of `--request-id`,
so retrying a request ID after **Delete Infinitary Inbox notes** and turning the inbox back on still returns the original `event` id,
`at` timestamp and `duplicate: true` without recording a second entry.
Only a missing file (`ENOENT`) reads as empty for `events.jsonl` and `inbox-request-ids.jsonl`;
any real read error fails the command rather than recording a duplicate or deleting the active log,
and appending after a torn trailing line without a newline starts a fresh line first.
Older builds omit `at` on `note` receipts and do not read `inbox-request-ids.jsonl` (`docs/saved-data/inbox-request-ids.md`, "Version and retention boundaries").
