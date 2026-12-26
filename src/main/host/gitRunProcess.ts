import type { HostChildSpawner } from "@core/host";
import { hostPlatform } from "@core/platform";
import { createUtilitySpawner } from "./utilitySpawner";

/**
 * The process that starts the app's gits, as a utility process
 * (src/core/workspace/gitRunner.ts). Only on Linux, where Node starts a child
 * with `fork` and so holds a large process for each one. The entry is the
 * built `gitRunProcess` (src/core/workspace/gitRunProcess.ts).
 */
export function createGitRunProcessSpawner(entryPath: string): HostChildSpawner | undefined {
  if (hostPlatform() !== "linux") return undefined;
  // i18n-exempt: a process name in the system's own process list, English like its siblings
  return createUtilitySpawner(entryPath, "Infinitary Git");
}
