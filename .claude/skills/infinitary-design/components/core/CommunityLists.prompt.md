Settings → Community: the runbooks and panels people share, above the project's GitHub, Discord and X rows.

**The head.**
An `Input` at its default size, the section's full width, its placeholder and name "Find a runbook or panel".
It narrows both lists by every word typed, over an item's name, line and author; Esc empties it.

**The lists.**
"Runbooks", then "Panels", each a `SectionLabel` over its rows, in name order.
Each row is its own `SettingRow` box, `ROW_GAP` apart.
A list draws six rows, then a ghost `sm` Button "Show more" that adds twenty and moves focus to the first new one.
While a search has words, a list with no match goes; when both go, one quiet line says "Nothing shared matches “{words}”."

**A row.**
Left to right: one button holding a 12 px Lucide chevron-right at `--fg-3`, the name at `--text-base` / 500 over "by {author} · v{version}" in mono `--text-xs`, and the item's line at `--text-sm` / `--fg-2`; then a secondary `sm` Button "Add".
"Added" or "Blocked by your organization" stands in place of Add, as a quiet word with no control.
Why an Add was refused shows under the row as every Settings row shows an error.

**Details.**
The row's button turns its chevron down and opens the details in the same box, under a `--line-1` hairline: a two-column list of quiet labels and values.
A runbook has Files, each a button that opens the file in the window's own text reader; a panel has the rows and words of its consent card: Reads, Uses, Moves, Changes, Keeps.
Both end with License, Repository as an underlined `--accent` link, and a secondary `sm` Button "Report".
One row is open at a time; Esc closes it, back on the row.

**States.**
Before the first answer a list says "Reading the list…"; with nothing shared, "No runbooks are shared yet."
Out of reach, one quiet line under the field says "Could not reach the list.
Last read: {ago}." with a secondary `sm` Button "Try again", and the rows last read stay.
None of these is a warning: nothing of the person's is wrong, so no `--warn` and no box.

**The way in from Runbooks and Panels.**
Each of those tabs ends its own rows with a "Community" label over one `SettingRow`, "Runbooks people share" or "Panels people share", whose secondary `sm` Button "Open Community" lands on that list (`SettingsTabs.prompt.md`, "A landed row").
The landing marks the whole list with the accent bar alone, `--space-2` out from its boxes and its heading, with no tint.

**Words.**
Say shared, never plugin, extension or registry.
