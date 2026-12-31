import type { AppDatabase } from "../db";
import type { Migration } from "../migration";

/**
 * A project may live on a Gitea server (`repos.forge_kind` `gitea`, a
 * sign-in file's kind `gitea`), which an older build reads as a kind it does
 * not know and cannot show or deliver to; its migration history check
 * refuses the profile instead (`docs/saved-data/gitea-projects.md`).
 */
export function guardGiteaProjects(_db: AppDatabase): void {}

export const migration: Migration = guardGiteaProjects;
