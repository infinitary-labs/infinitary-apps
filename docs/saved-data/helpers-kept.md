# Which computers gave the helpers Claude Code still held

Once on each computer after the update, the helpers' conversations its Claude folders still hold are copied into the record (`docs/task-retention.md`,
"Helpers' conversations").
The home keeps which computers are done in a settings row of its own,
`held-helpers-kept`,
a list of computer ids with the home itself as `this-mac`.
A computer that runs work keeps its own mark,
the file `helpers-kept.json` in its data folder,
which says only that its pass finished.
An older build reads neither and copies no helper.
A row that cannot be read, or a file that is gone, counts as no pass, so it runs again and copies only what the record lacks.
The copied conversations stand in the record under `sessions/<session>/subagents/`,
which an older build leaves as they are.
No database migration or saved-data format revision is needed.
