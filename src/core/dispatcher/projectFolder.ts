import { realpath } from "node:fs/promises";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { RepoPolicyPatch, RepoView } from "@shared/repos";
import type { CoreServices } from "../coreServices";
import { KeyedTurns } from "../keyedTurns";
import { keyOrId } from "../tasks/taskWriter";
import { followFolder } from "../workspace/folderFollow";
import { pathExists } from "../workspace/worktreeLink";

type FolderServices = Pick<CoreServices, "repos" | "tasks" | "supervisor">;

/** Two changes of one project's folder never overlap: each re-reads what the one before it left. */
const changing = new KeyedTurns();

/**
 * Saves a project's changes, and when they name the place its folder moved
 * to, takes its open tasks along (docs/fleet.md, "Following a moved folder"):
 * the working copies here are linked to the folder's new place, then the
 * project's row and its tasks' change in one write (`save`). A folder that
 * lacks a started task's work is refused by that task's name. A refusal, or a
 * save that throws, leaves the links and the record as they were; a stop
 * between the links and the write leaves links that already work, and naming
 * the folder again does both.
 */
export async function saveFollowingFolder(
  services: FolderServices,
  repoId: string,
  changes: RepoPolicyPatch,
  save: () => RepoView,
): Promise<RepoView> {
  const { path } = changes;
  if (path === undefined) return save();
  return changing.run(repoId, async () => {
    const before = services.repos.checkConfigure(repoId, changes);
    const to = await realpath(path);
    if (to === before.path) return save();
    const live = services.tasks.listLive().filter((record) => record.repoId === repoId);
    const started = [];
    // A task on another computer has its copy there, whatever stands at that path here.
    for (const record of live)
      if (!record.deviceId && record.worktreeDir && (await pathExists(record.worktreeDir)))
        started.push(record);
    const follow = await followFolder(
      to,
      started.map((record) => ({ cwd: record.worktreeDir, branch: record.branch })),
    );
    if (follow.missing) {
      const missing = new Set(follow.missing);
      const tasks = started
        .filter((record) => missing.has(record.worktreeDir))
        .map((record) => `${keyOrId(record)} "${record.title}"`);
      throw new Error(m.projectsFolderLacksWork({ tasks: formatList(tasks) }));
    }
    let saved: RepoView;
    try {
      saved = services.tasks.followFolder(repoId, before.path, to, save);
    } catch (caught) {
      await follow.undo();
      throw caught;
    }
    services.supervisor.followFolder(
      live.map((record) => record.id),
      before.path,
      saved.path,
    );
    return saved;
  });
}
