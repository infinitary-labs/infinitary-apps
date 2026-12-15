/**
 * Files in a journey's home for the paths a card names: the host's existence
 * check reads them before a path links or shows in its folder.
 * @journey-area src/main/ipc/localPaths.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Writes each file, by its path under `homeDir`, with its folders; answers each file's absolute path. */
export function seedHomeFiles(homeDir: string, files: readonly string[]): string[] {
  return files.map((relative) => {
    const path = join(homeDir, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${relative}\n`);
    return path;
  });
}
