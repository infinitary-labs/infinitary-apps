/**
 * Real git for the workspace service's tests: a service on a scratch data
 * folder, alone or with its default project already made.
 */

import { cpSync, mkdirSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { type AppPaths, appPathsFor } from "../../src/core/paths";
import { CopyPlaces } from "../../src/core/workspace/copyPlaces";
import { git } from "../../src/core/workspace/git";
import { WorkspaceService } from "../../src/core/workspace/workspaceService";
import { scratchDir } from "./scratchDirs";

export function emptyService() {
  const userData = scratchDir("infinitary-ws-");
  const paths = appPathsFor(userData);
  return { paths, workspace: new WorkspaceService(paths) };
}

/** The rules of a data folder where a fresh folder was chosen for working copies, and that folder. */
export async function chosenCopies(paths: AppPaths, ...projects: string[]) {
  const dataDir = dirname(paths.workingCopiesFile);
  mkdirSync(dataDir, { recursive: true });
  const folder = realpathSync(scratchDir("infinitary-copies-"));
  const copyPlaces = new CopyPlaces({
    file: paths.workingCopiesFile,
    dataDir,
    worktreesDir: paths.worktreesDir,
    projects: () => projects.map((path) => ({ name: path, path })),
  });
  await copyPlaces.choose(folder);
  return { copyPlaces, folder };
}

// Only preparation is shared: no test ever opens this repository for writes.
// Making it is still exercised by `workspaceService.test.ts`, which makes one lazily.
let defaultRepoTemplate: Promise<string> | undefined;

/** A service whose default project is a copy of one made once per test file. */
export async function service() {
  defaultRepoTemplate ??= (async () => {
    const { workspace } = emptyService();
    const repo = await workspace.ensureDefaultRepo();
    await git(repo, ["config", "maintenance.auto", "false"]);
    return repo;
  })();
  const fixture = emptyService();
  mkdirSync(dirname(fixture.paths.defaultWorkspaceDir), { recursive: true });
  cpSync(await defaultRepoTemplate, fixture.paths.defaultWorkspaceDir, { recursive: true });
  return fixture;
}
