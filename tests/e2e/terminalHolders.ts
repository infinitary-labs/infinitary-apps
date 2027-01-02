import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { holderRecordSchema, SERVICE_HOLDERS } from "../../src/core/terminals/holder/holderLine";

/** What holds a data folder's terminals now, by its records (docs/terminals.md, "The holder"). */
export function holders(dataDir: string, folder = SERVICE_HOLDERS): number[] {
  const at = join(dataDir, folder);
  if (!existsSync(at)) return [];
  return readdirSync(at)
    .filter((name) => name.endsWith(".json"))
    .map((name) => holderRecordSchema.parse(JSON.parse(readFileSync(join(at, name), "utf8"))).pid);
}
