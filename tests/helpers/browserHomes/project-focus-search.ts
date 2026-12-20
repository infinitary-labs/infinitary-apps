import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedProject } from "../../../src/core/workspace/seedProject";
import type { HomeRead } from "../browserFreshHome";

export const asked: HomeRead[] = [];

export default function seed(userDataDir: string, names: string[]) {
  const db = openDatabase(userDataDir);
  try {
    for (const [index, name] of names.entries()) {
      const path = join(userDataDir, name);
      mkdirSync(path);
      // The board breaks creation-time ties by id.
      seedProject(db, { id: `repo-${String(index).padStart(2, "0")}`, name, path });
    }
  } finally {
    db.close();
  }
}
