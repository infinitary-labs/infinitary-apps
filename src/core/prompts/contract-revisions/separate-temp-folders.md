# A temporary folder of each task's own

Two tasks on one computer shared the system's temporary folder, so one that wrote a file name the other used replaced its words, and a change story read from there published another project's words (https://github.com/infinitary-labs/infinitary-apps/issues/4068).
Each task's commands now take the task's own folder as `TMPDIR`, `TMP` and `TEMP`, and a command that publishes reads files only from the task's own folders and working copy (`docs/task-retention.md`, `docs/axi-commands/files-a-published-call-reads.md`).

The one served home is the crew's evidence guide (`tempLifetime`, `src/core/prompts/crewGuides.ts`), which told a crewmate not to point temporary folders there.
The first mate's prompt and tools do not change, so its fixed context does not grow.

## Served sentence ledger

- Before: Do not redirect every process's temp dir there or alter another project's own test conventions.
  After: Do not alter another project's own test conventions.
  Mark: dropped: the first half, since the app itself now points every command's temporary folder there; the second half is kept.
- Added: Your shell's TMPDIR, TMP and TEMP name it already: write temporary files as "$TMPDIR/name", never in /tmp, which every task on the computer shares. In a container none of the three is set, so name this folder by its path there.
- Added: On a Mac a bare mktemp ignores TMPDIR.
- Added: What a card, a change story or a write to the code host reads must be in your own folders or working copy.
- Added: A program kept running past the close needs a folder elsewhere.
