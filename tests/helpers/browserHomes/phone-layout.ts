import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedProject } from "../../../src/core/workspace/seedProject";
import type { HomeRead } from "../browserFreshHome";
import stack, { asked as threads } from "./focus-recovery-stack";

type Input = Parameters<typeof stack>[1] & { projects: { name: string; key: string }[] };

/** The notes' threads, and what the phone's Settings pages read. */
export const asked: HomeRead[] = threads;

/** The same three notes the focus test stacks, with a project of one repository for each of `projects`. */
export default function seed(userDataDir: string, input: Input): void {
  stack(userDataDir, input);
  const db = openDatabase(userDataDir);
  try {
    for (const [index, { name, key }] of input.projects.entries())
      seedProject(db, {
        id: `repo-${name}`,
        name,
        path: join(userDataDir, name),
        setupKind: "init",
        runsOn: null,
        addedAt: 1000 + index,
        key,
      });
  } finally {
    db.close();
  }
}
