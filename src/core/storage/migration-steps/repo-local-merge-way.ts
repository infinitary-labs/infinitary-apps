import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * How a merge is written in a repository (docs/project-files.md,
 * "Settings"): null on every existing row, which reads as a merge commit.
 * `RepoRegistry` is the only writer; no published view reads it. Dropping
 * the column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "repos", "local_merge_way", "TEXT");
