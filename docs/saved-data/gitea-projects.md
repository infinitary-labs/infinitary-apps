# Projects on Gitea

`guardGiteaProjects` (`src/core/storage/migration-steps/gitea-projects.ts`, `GITEA_PROJECTS_VERSION` in `db.ts`) alters no tables; Gitea rows store `forge_kind = 'gitea'` and `forges/` kind `gitea`.
Opening a profile with this build applies the migration whether or not a Gitea project exists, so older builds refuse it before services start (`docs/saved-data-compatibility.md`).
A source run saves `before-source-run/` before upgrading; restoring it recovers the database, while Gitea keys stay in `forges/` until sign-out in Settings → Integrations.
Undoing the migration deletes its history row once no repository carries `forge_kind = 'gitea'`.
