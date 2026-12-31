# Leaving merges to the person

A migration adds `repos.leave_merges`, an integer that is 0 on every existing project and 1 when the person chose Leave merges to me (`docs/forge.md`, "A project that leaves merges to the person").
Every project saved before it reads 0 and keeps offering merge cards and merging as before.
`RepoRegistry` is the column's only writer: `configure` writes 1 or 0 for the person's switch.
No published view reads the column; undoing it drops the column and removes the migration's history row.
An older build refuses the upgraded profile, because its migration history names a migration it does not know ("Before services start").
