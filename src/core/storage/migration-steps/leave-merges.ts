import { addColumn } from "../addColumn";
import type { AppDatabase } from "../db";
import type { Migration } from "../migration";

/**
 * Whether a project leaves every merge to the person (docs/forge.md,
 * "A project that leaves merges to the person"), 0 on every existing row, which keeps
 * offering merge cards and merging as before. `RepoRegistry` is the only
 * writer; no published view reads it. Dropping the column reverses it.
 */
export function addLeaveMergesColumn(db: AppDatabase): void {
  addColumn(db, "repos", "leave_merges", "INTEGER NOT NULL DEFAULT 0");
}

export const migration: Migration = addLeaveMergesColumn;
