# Deleted inbox request IDs

When the person runs **Delete Infinitary Inbox notes** (`Inbox.delete` in `src/core/integrations/providers/inbox.ts`),
Infinitary appends one JSON line per event in `events.jsonl` that carried a `request_id` to `userData/integrations/inbox-request-ids.jsonl` (mode 0600) before removing `userData/integrations/inbox/`.
Each line holds `{ "sha256": "<hex>", "id": "<event id>", "at": <epoch ms> }` and never stores note text, `source` or the plaintext `request_id`.
A line already recorded by `sha256` is not appended again,
and a malformed or truncated line (from an interrupted write) is ignored while a later delete inserts a newline before appending if the file did not end with one.
Deleting an inbox whose notes carried no `request_id` writes no file.

An older build never reads `inbox-request-ids.jsonl` and leaves it untouched, so returning to a newer build still recognizes those request IDs.
Reset Infinitary wipes the data folder and removes the file with the rest.
No database migration or saved-data format revision is needed.
