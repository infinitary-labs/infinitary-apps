import type { HostChildSpawner } from "@core/host";
import { createUtilitySpawner } from "./utilitySpawner";

/**
 * The query process behind the `sql` read, as a utility process: a real
 * process the core can kill when a statement runs past its cap (one native
 * SQLite step cannot be interrupted). The entry is the built `sqlProcess`
 * (src/core/sql/sqlProcess.ts).
 */
export function createSqlProcessSpawner(entryPath: string): HostChildSpawner {
  return createUtilitySpawner(entryPath, "Infinitary Records");
}
