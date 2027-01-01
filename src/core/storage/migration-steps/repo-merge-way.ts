import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * The merge the person chose for a project's pull requests
 * (docs/saved-data/repo-merge-way.md): null on every existing row, which keeps
 * the default order. `RepoRegistry.configure` is the only writer. Dropping the
 * column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "repos", "merge_way", "TEXT");
