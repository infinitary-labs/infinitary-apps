# A repository's local merge way

The migration `src/core/storage/migration-steps/repo-local-merge-way.ts` adds nullable `repos.local_merge_way`: how a merge is written in a repository, `merge`, `squash` or `rebase`.
`RepoRegistry` is its only writer.
Every existing row keeps it null and reads as a merge commit.
An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
