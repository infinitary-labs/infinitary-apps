# When the space deleted words leave was cleared

The settings key `freed-words` keeps `{ clearedAt, owed }`:
when a pass last cleared the space that words from outside left in the record's own files,
and whether words went since (`FreedWords`,
`src/core/storage/freedWords.ts`;
`docs/task-retention.md`,
"The space deleted words leave").
A record without it, or with one this build cannot read, had no pass yet, so the next one is a first pass, which clears every free page too.

A first pass keeps those pages in a table of its own, `freed_pages`, which holds only zeroes and is dropped as the pass ends.
One an app's end left behind is finished by the next pass; a build that does not know the table never reads it.

An older build that writes the record does not zero what it frees and leaves the key as it is.
What it freed inside the three tables goes with this build's next pass,
which comes once the record holds words from outside again or loses some,
and a whole page it freed stays as it is until something is written over it.
No database migration or saved-data format revision is needed.
