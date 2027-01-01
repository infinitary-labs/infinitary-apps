# A project's merge method

The migration `src/core/storage/migration-steps/repo-merge-way.ts` adds the nullable `repos.merge_way`:
the merge the person chose for that project's pull requests, `squash`, `rebase` or `merge` (`docs/forge.md`, "A requested merge").
`RepoRegistry.configure` is its only writer.
Every existing row keeps null, which keeps the default order, and a value this build does not know reads the same way.
An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
Dropping the column and removing the migration's history row undoes it.
The format revision therefore stays at 1.
