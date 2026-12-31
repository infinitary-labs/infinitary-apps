import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * The one account a project's work runs on (docs/saved-data/project-account.md):
 * its key as Use on names accounts, null on every existing row, which reads
 * Any account its Use on allows. `ProjectStore.setAccount` is the only
 * writer. Dropping the column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "projects", "account", "TEXT");
