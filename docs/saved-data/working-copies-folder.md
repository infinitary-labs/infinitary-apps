# The folder for working copies

`working-copies.json` in the data folder keeps the folder the person chose for tasks' working copies:
`version`,
always 1,
and `folder`,
a full path,
or null once they went back to the default (`docs/architecture.md`,
"Working copies").
`CopyPlaces` is its only writer, and no file means none was ever chosen, so a profile from before it reads as it did.
A file that can't be read refuses new starts until the person chooses again, rather than using the default.
Each copy made in that folder has an `infinitary-copy.json` in its own entry in the project's git, which git removes with the entry.
A record that moves to another computer takes neither.
An older build ignores both:
it makes new copies in the data folder,
reaches the ones already made by the path their task's record names,
closes them there with git's own removal,
and lets git's own cleanup prune missing worktrees again.
So close those tasks before going back to one.
The format revision stays at 1.
