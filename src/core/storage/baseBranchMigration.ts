import { addColumn } from "./addColumn";
import type { AppDatabase } from "./db";

/**
 * Project-level custom base branch defaults: `working_branch` names the branch
 * new tasks start from and target by default (null keeps the repository default
 * branch), and `ask_base_branch` records whether to ask for a custom base branch
 * before starting any task in the project (0 keeps starting without asking).
 * `RepoRegistry` is the only writer; no published view reads them. Dropping the
 * columns reverses the migration.
 */
export function addBaseBranchColumns(db: AppDatabase): void {
  addColumn(db, "repos", "working_branch", "TEXT");
  addColumn(db, "repos", "ask_base_branch", "INTEGER NOT NULL DEFAULT 0");
}
