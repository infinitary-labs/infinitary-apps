# Projects on Gitea

The migration `src/core/storage/migration-steps/gitea-projects.ts` (`guardGiteaProjects`, `GITEA_PROJECTS_VERSION` in `src/core/storage/db.ts`) changes no tables or rows.
A project may live on a Gitea server: `repos.forge_kind` then reads `gitea`, and the sign-in file the server's key lives in names the kind `gitea`.
A build that predates Gitea reads that kind as one it does not know, so opening a profile with this build applies the migration whether or not a Gitea project exists, and any older build refuses that profile afterwards before any service starts (`docs/saved-data-compatibility.md`, "Before services start").
A run from source keeps `before-source-run/` before the first open that adds this migration (`docs/saved-data-compatibility.md`, "A run from source"), and going back means copying those files back into the folder.
That backup holds the database and not a Gitea key: the key stays in `forges/` until the person signs out of Gitea in Settings → Integrations, which is a separate step from restoring the copy.
Undoing the migration removes its history row once no repository carries `forge_kind = 'gitea'`.
