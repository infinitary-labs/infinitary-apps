# Inbox `note` receipts and deleted request IDs

`infinitary-axi note` now includes `at` (the ISO-8601 timestamp when the event was first recorded) on every receipt,
both when newly recorded (`recorded: true`) and when deduplicated (`duplicate: true`).
A duplicate match checks `events.jsonl` first and then `userData/integrations/inbox-request-ids.jsonl` by the SHA-256 hex digest of `--request-id`,
so retrying a request ID after **Delete Infinitary Inbox notes** and turning the inbox back on still returns the original `event` id,
`at` timestamp and `duplicate: true` without recording a second entry.
