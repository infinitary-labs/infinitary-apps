import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll } from "vitest";

/** Where the fixture's test names a scratch folder to write into once the cleanup has removed it. */
export const WRITTEN_AGAIN = "INFINITARY_FIXTURE_WRITTEN_AGAIN";

// Listed before the shared cleanup, so this hook runs after it.
afterAll(() => {
  const folder = process.env[WRITTEN_AGAIN];
  if (!folder) return;
  mkdirSync(join(folder, "devices"), { recursive: true });
  writeFileSync(join(folder, "devices", "seen.json"), "{}");
});
