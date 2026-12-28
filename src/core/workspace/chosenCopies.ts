import { dirname, join, resolve } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { pathExists } from "../plainFs";
import { type CopyPlaces, HOLDS_OTHER_WORK } from "./copyPlaces";
import { holdsOtherWork } from "./markedCaches";
import type { DispatchBase, TaskWorkspace } from "./workspaceService";

/**
 * A task's start, move and close once a folder for copies was chosen
 * (docs/architecture.md, "Working copies"). `WorkspaceService` asks here only
 * then; `CopyPlaces` holds the rules of the folder itself.
 */

/** What a task's copy starts from: a dispatch base, or an exact commit in the copy its record names. */
export type CopyStart = DispatchBase | { headSha: string; previousHead?: string; copy?: string };

/** Where a task's copy is or goes once a folder for copies was chosen; without it, by the choice alone. */
export type CopyPlace = {
  /** The copy the task's record names. */
  recorded?: string | undefined;
  /** Where a new copy goes, fixed before it is made (`placeForMovingCopy`); null is the app's own folder. */
  target?: string | null;
};

/**
 * Makes the task's copy with `make`, which works in the app's own folder or
 * at the copy it is given: one the task already has is used where it is
 * (`copyMadeBefore`), and a new one is then moved to the chosen folder.
 */
export async function startInPlace(
  places: CopyPlaces,
  worktreesDir: string,
  task: { taskId: string; repo: string; startAt: CopyStart | undefined; place: CopyPlace },
  make: (startAt: CopyStart | undefined, copy?: string) => Promise<TaskWorkspace>,
): Promise<TaskWorkspace> {
  const { taskId, repo, place } = task;
  let from = task.startAt;
  let { recorded } = place;
  if (from && "headSha" in from) {
    const { copy, ...start } = from;
    from = start;
    recorded = copy || recorded;
  }
  const target = place.target === undefined ? await places.targetFor(repo, taskId) : place.target;
  const before = await copyMadeBefore(places, worktreesDir, repo, taskId, recorded);
  if (before) {
    if (place.target && before !== place.target)
      throw new Error(m.projectsCopiesTaken({ path: before }));
    return make(from, before);
  }
  if (target) await places.refuseTaken(target);
  const made = await make(from);
  if (!target) return made;
  await places.moveOut(repo, taskId, target);
  return { ...made, cwd: target };
}

/**
 * The copy the task already has, by its record or its mark in the project's
 * git, or null when a new one is to be made. A copy outside the app's
 * worktrees folder counts only when it is provably the task's; anything
 * else at its path refuses the start and is left alone.
 */
async function copyMadeBefore(
  places: CopyPlaces,
  worktreesDir: string,
  repo: string,
  taskId: string,
  recorded: string | undefined,
): Promise<string | null> {
  await places.finishMove(repo, taskId);
  const own = resolve(worktreesDir, taskId);
  if (recorded && resolve(recorded) === own && (await pathExists(own))) return own;
  const marked = await places.markedCopy(repo, taskId);
  for (const path of new Set([recorded, marked])) {
    if (!path || resolve(path) === own) continue;
    if (await pathExists(path)) {
      if (
        (await places.ownsCopyOf(repo, path, taskId)) ||
        (path === recorded && (await places.handedOverCopyOf(repo, path, taskId)))
      )
        return path;
      throw new Error(m.projectsCopiesTaken({ path }));
    }
    // Its whole folder gone is more likely renamed or unmounted than deleted.
    const folder = dirname(dirname(path));
    if (path === marked && !(await pathExists(folder)))
      throw new Error(m.projectsCopiesAway({ path: folder }));
  }
  return null;
}

/**
 * Where a task that moves to this computer gets its copy; null is the app's
 * own folder. Throws in words when the chosen folder cannot take it, or when
 * a copy of the task's is there already, which undoing the move would remove.
 */
export async function placeForMovingCopy(
  places: CopyPlaces,
  taskId: string,
  repoDir: string | undefined,
): Promise<string | null> {
  if (!repoDir) {
    await places.checkChosen();
    return null;
  }
  const target = await places.targetFor(repoDir, taskId);
  const marked = (await pathExists(repoDir)) ? await places.markedCopy(repoDir, taskId) : null;
  if (marked && (await pathExists(marked)))
    throw new Error(m.projectsCopiesTaken({ path: marked }));
  if (target) await places.refuseTaken(target);
  return target;
}

/**
 * Where the task's copy is to be removed from, or null when it stays with its
 * files and branch: one that holds another checkout, or one outside the data
 * folder that is not provably the task's. A copy leaves a chosen folder only
 * by coming home first (`CopyPlaces.bringHome`); false when the task's own
 * could not come all the way home yet.
 */
export async function copyToRemove(
  places: CopyPlaces,
  worktreesDir: string,
  { cwd, taskId, repoDir }: TaskWorkspace,
): Promise<string | false | null> {
  const own = join(worktreesDir, taskId);
  // A quit cut its way out or home short: the copy is here already. It throws
  // only for a copy here with the task's mark, whose links still need mending.
  const from = await places.finishMove(repoDir, taskId).catch(() => false as const);
  const at = from === cwd ? own : cwd;
  if (from === false && at !== own) return false;
  // With its folder gone only its entry in git and its branch are left to remove.
  if (!(await pathExists(at))) return (await pathExists(own)) ? null : own;
  if (!(await places.inDataFolder(at))) return places.bringHome(at, taskId);
  if (!(await holdsOtherWork(at))) return at;
  console.warn(`[workspace] left ${at} in place: ${HOLDS_OTHER_WORK}`);
  return null;
}
