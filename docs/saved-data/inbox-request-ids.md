# Deleted inbox request IDs

When the person runs **Delete Infinitary Inbox notes** (`Inbox.delete` in `src/core/integrations/providers/inbox.ts`),
Infinitary appends and syncs to disk (`fsync` on the file via `AppendLog` in `src/core/storage/appendLog.ts` and,
on POSIX,
on its parent directory) one JSON line per event in `events.jsonl` that carried a `request_id` to `userData/integrations/inbox-request-ids.jsonl` (mode 0600) before removing `userData/integrations/inbox/`.
On Windows,
`fsync` on an open directory handle is not supported (`EPERM`,
`EINVAL` and `EISDIR` on directory `fsync` are ignored while `open`,
`close` and `EIO` still abort before removal),
and `0600` is a POSIX file mode rather than a Windows ACL guarantee.
Each line holds `{ "sha256": "<hex>", "id": "<event id>", "at": <epoch ms> }` and never stores note text, `source` or the plaintext `request_id`.
A line already recorded by `sha256` is not appended again,
and a malformed or truncated line (from an interrupted write) is ignored while a later append to either `events.jsonl` or `inbox-request-ids.jsonl` inserts a newline first if the file did not end with one.
Only `ENOENT` (a genuinely missing file) reads as empty for `events.jsonl` and `inbox-request-ids.jsonl`;
any real I/O or permission error propagates instead of confirming acceptance or deleting the only copy of `events.jsonl`,
file mode `0600` is enforced before appending payload bytes,
and a receipt-recording error inside `Scheduler.noteDecision` is warned separately without skipping later acknowledged runs or one-time rule retirement.
`Inbox.binding()` declares `localRemove: true`,
so a local deletion failure propagates out of `IntegrationsService.remove` without clearing pause state or connection references (leaving the key and log intact when the failure happens before folder removal begins),
while remote bindings keep best-effort sign-out removal.
Deleting an inbox whose notes carried no `request_id` writes no file.

## Version and retention boundaries

- **Upgrade (older build to newer build):**
  Existing `events.jsonl` written by an older build is read unchanged,
  and deleting inbox notes on the newer build saves its `request_id` digests with their original event IDs and first-recorded times into `inbox-request-ids.jsonl`.
- **Downgrade and return (newer build to older build and back):** An older build ignores `inbox-request-ids.jsonl` and leaves it untouched.
  If a previously deleted `request_id` is sent again while running an older build, that older build records it anew into `events.jsonl` with a new event ID and timestamp.
  Returning to a newer build checks the live `events.jsonl` before `inbox-request-ids.jsonl`,
  so retries while that log stays live answer with the newer live event ID;
  once inbox notes are deleted again on the newer build,
  the earlier `sha256` entry already in `inbox-request-ids.jsonl` wins and is kept,
  so subsequent retries answer with the original event ID and time again.
- **Detection on older builds:**
  Older builds omit `at` on `infinitary-axi note` receipts;
  callers can check for `at` (alongside the app version) to know whether the running app remembers request IDs across deletion.
- **Automation copies:** Deleting inbox notes removes only the inbox folder; copies an Automation rule already delivered into its runs or saved conversations remain there.
- **Reset, backups and other computers:** Reset Infinitary wipes the data folder and removes `inbox-request-ids.jsonl` with the rest.
  Restoring an older backup or running on another computer only remembers request IDs present in that folder.

No database migration or saved-data format revision is needed.
