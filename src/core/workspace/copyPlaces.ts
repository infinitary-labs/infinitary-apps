import { randomUUID } from "node:crypto";
import { type BigIntStats, constants, lstatSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import type { CopiesFolderView } from "@shared/repos";
import { z } from "zod";
import {
  access,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "../plainFs";
import { removeAll } from "../removeWhole";
import { cleanupsSettled, gitFolderOf, holdWorktreePruning, withWorktreeFiles } from "./git";
import { gitPath, writeOver } from "./linkFiles";
import { holdsOtherWork } from "./markedCaches";
import { sameOrInside } from "./repoFolders";

/** The file in a copy's own git entry that says the app made the copy, for which task, and where. */
export const COPY_MARK = "infinitary-copy.json";

const settingSchema = z.strictObject({ version: z.literal(1), folder: z.string().nullable() });

const markSchema = z.strictObject({
  // Names a folder in the app's worktrees folder, so it is never a path.
  task: z.string().refine((task) => task !== "" && basename(task) === task && !/^\.+$/.test(task)),
  path: z.string().refine(isAbsolute),
  data: z.string(),
});

/** Why a copy that `holdsOtherWork` stays, for the log. */
// i18n-exempt: a reason in the log, never shown to a person
export const HOLDS_OTHER_WORK =
  "it holds another checkout, a mounted disk or a folder that cannot be read";

type Mark = z.infer<typeof markSchema>;

export type CopyPlacesOptions = {
  /** Where the choice is kept (`AppPaths.workingCopiesFile`). */
  file: string;
  /** The app's data folder. */
  dataDir: string;
  worktreesDir: string;
  /** The managed projects, which a copy never goes inside. */
  projects: () => readonly { name: string; path: string }[];
  /** The repository tasks without a project work in. */
  defaultRepo?: string;
  /** Which disk a path is on; tests stand another disk in. */
  deviceOf?: (path: string) => bigint;
};

/** A copy the app made in a chosen folder, as its mark tells it. */
export type MarkedCopy = { taskId: string; path: string };

/**
 * The folder the person chose for tasks' working copies, and the proof that
 * a copy in it is the app's own (docs/architecture.md, "Working copies").
 *
 * The chosen folder may hold other tools' worktrees of the same projects. So
 * the app never lists it and never deletes in it: a copy is made in the data
 * folder and renamed out, and renamed back in before it is closed. Each copy
 * carries a mark in its own entry in the project's git, and only one whose
 * links and mark still match counts as the app's.
 *
 * Until a folder is first chosen there is no file, and nothing here applies.
 */
export class CopyPlaces {
  constructor(private readonly options: CopyPlacesOptions) {}

  /** Whether a folder was ever chosen here, one put back to the default or a choice that cannot be read included. */
  async everChosen(): Promise<boolean> {
    return this.everChosenNow();
  }

  /** `everChosen` at once, for a caller that must not wait where nothing was ever chosen. */
  everChosenNow(): boolean {
    try {
      lstatSync(this.options.file);
      return true;
    } catch (caught) {
      return !isGone(caught);
    }
  }

  /** Holds the part of git's cleanup that drops every missing worktree's entry, other tools' too. Never released. */
  async holdPruningOnceChosen(): Promise<void> {
    if (await this.everChosen()) holdWorktreePruning();
  }

  async view(): Promise<CopiesFolderView> {
    const byDefault = { path: this.options.worktreesDir, custom: false };
    if (!(await this.everChosen())) return byDefault;
    let folder: string | null;
    try {
      folder = await this.chosen();
    } catch (caught) {
      return { path: "", custom: true, problem: messageOf(caught) };
    }
    return folder === null ? byDefault : { path: folder, custom: true };
  }

  /** Chooses where new copies go; null puts it back to the default. Copies already made stay where they are. */
  async choose(raw: string | null): Promise<CopiesFolderView> {
    if (raw === null) {
      if (await this.everChosen()) await this.save(null);
      return this.view();
    }
    const trimmed = raw.trim();
    if (!isAbsolute(trimmed)) throw new Error(m.projectsCopiesNotFullPath());
    const folder = resolve(trimmed);
    const real = await this.checkFolder(folder);
    for (const { path, name } of this.options.projects()) await this.parentFor(real, path, name);
    const release = (await this.everChosen()) ? undefined : holdWorktreePruning();
    try {
      // A cleanup already running could still prune a worktree that is only away.
      if (release) await cleanupsSettled();
      await this.save(folder);
    } catch (caught) {
      release?.();
      throw caught;
    }
    return this.view();
  }

  /**
   * Where a new copy for the task goes, or null for the data folder. Throws
   * in words when the chosen folder cannot take it: the app never makes that
   * folder and never falls back to the default.
   */
  async targetFor(repoDir: string, taskId: string): Promise<string | null> {
    const folder = await this.chosen();
    if (folder === null) return null;
    const real = await this.checkFolder(folder);
    return join(await this.parentFor(real, repoDir, this.nameOf(repoDir)), taskId);
  }

  /** The checks of the chosen folder alone, for a task whose project is not on this computer yet. */
  async checkChosen(): Promise<void> {
    const folder = await this.chosen();
    if (folder !== null) await this.checkFolder(folder);
  }

  /** Refuses a target where anything is, a dangling link included. */
  async refuseTaken(target: string): Promise<void> {
    if (await present(target)) throw new Error(m.projectsCopiesTaken({ path: target }));
  }

  /**
   * Whether the folder at `path` is the copy the app made there for the task:
   * a real folder with no link on its way, linked both ways with its entry in
   * the project's git, whose mark names this task, path and data folder. Any
   * doubt is a no.
   */
  async ownsCopy(path: string, taskId: string): Promise<boolean> {
    try {
      return (await realpath(path)) === path && (await this.entryOf(path, path, taskId)) !== null;
    } catch {
      return false;
    }
  }

  /** Whether the task's own copy at `path` belongs to the repository at `repoDir`. */
  async ownsCopyOf(repoDir: string, path: string, taskId: string): Promise<boolean> {
    if (!(await this.ownsCopy(path, taskId))) return false;
    return (await gitFolderOf(path)) === (await gitFolderOf(repoDir));
  }

  /**
   * Whether `path` is the task's copy that this computer's work handed over
   * (docs/devices.md, "The work already there"). It has no mark, so only its
   * one place in the data folder's own `work` folder counts, linked both ways
   * with this repository.
   */
  async handedOverCopyOf(repoDir: string, path: string, taskId: string): Promise<boolean> {
    if (path !== join(this.options.dataDir, "work", "worktrees", taskId)) return false;
    try {
      const entry = await linkOf(path, path);
      if (!(await lstat(path)).isDirectory() || !entry) return false;
      if ((await realpath(await namedBy(entry))) !== (await realpath(join(path, ".git"))))
        return false;
      return (await gitFolderOf(path)) === (await gitFolderOf(repoDir));
    } catch {
      return false;
    }
  }

  /** The task's copy in a chosen folder by its mark in the project's git, whether or not it is there now. */
  async markedCopy(repoDir: string, taskId: string): Promise<string | null> {
    const marks = await this.marksIn(repoDir);
    return marks.find(({ mark }) => mark.task === taskId)?.mark.path ?? null;
  }

  /** Every copy in a chosen folder that is still the app's own, read from the projects' git and never from the folder. */
  async markedCopies(): Promise<MarkedCopy[]> {
    const repos = this.options.projects().map((project) => project.path);
    const { defaultRepo } = this.options;
    if (defaultRepo && (await present(join(defaultRepo, ".git")))) repos.push(defaultRepo);
    const found = new Map<string, MarkedCopy>();
    for (const repo of repos) {
      for (const { mark } of await this.marksIn(repo).catch(() => [])) {
        if (await this.ownsCopy(mark.path, mark.task))
          found.set(mark.path, { taskId: mark.task, path: mark.path });
      }
    }
    return [...found.values()];
  }

  /**
   * Moves the task's copy from the data folder to `target` in one rename, its
   * entry in git marked and pointed there first. When it fails before the
   * rename the copy is still in the data folder, its entry pointed back; the
   * chosen folder is only ever added to.
   */
  moveOut(repoDir: string, taskId: string, target: string): Promise<void> {
    return withWorktreeFiles(repoDir, async () => {
      const home = this.homeOf(taskId);
      const entry = await linkOf(home, home);
      if (!entry) throw new Error(m.projectsCopiesMoveFailed({ path: target }));
      const parent = dirname(target);
      try {
        if (!(await present(parent))) await mkdir(parent);
        // i18n-exempt: the reason in the log, never shown to a person
        if (!(await lstat(parent)).isDirectory()) throw new Error(`${parent} is not a folder.`);
        const mark: Mark = { task: taskId, path: target, data: await this.data() };
        await writeFile(join(entry, COPY_MARK), `${JSON.stringify(mark)}\n`, { mode: 0o600 });
        writeOver(join(entry, "gitdir"), Buffer.from(`${gitPath(join(target, ".git"))}\n`));
        // A relative link would name nothing from the copy's new place.
        const link = join(home, ".git");
        const absolute = `gitdir: ${gitPath(entry)}\n`;
        if ((await readFile(link, "utf8")) !== absolute) writeOver(link, Buffer.from(absolute));
        await this.refuseTaken(target);
        await rename(home, target);
      } catch (caught) {
        await this.pointHome(entry, home);
        console.warn(`[workspace] could not move a working copy to ${target}:`, caught);
        await this.refuseTaken(target);
        throw new Error(m.projectsCopiesMoveFailed({ path: target }), { cause: caught });
      }
      if (!(await this.ownsCopy(target, taskId)))
        throw new Error(m.projectsCopiesTaken({ path: target }));
    });
  }

  /**
   * Brings the task's copy at `path` back to the data folder and answers
   * where it is there, the only way the app takes anything out of a chosen
   * folder. The mark is read again on what arrived, so something put in the
   * copy's place in the meantime goes straight back. Null is a folder that is
   * not the task's copy, left alone; false is the task's copy not brought all
   * the way home, to be tried again. The log says why.
   */
  async bringHome(path: string, taskId: string): Promise<string | false | null> {
    const kept = (why: string, caught?: unknown): false => {
      console.warn(`[workspace] left ${path} in place: ${why}`, ...(caught ? [caught] : []));
      return false;
    };
    // i18n-exempt: a reason in the log, never shown to a person
    const notOwn = "it is not this task's own working copy";
    if (!(await this.ownsCopy(path, taskId))) {
      kept(notOwn);
      return null;
    }
    // Its own links would break in the move, and its files would go with the copy.
    if (await holdsOtherWork(path)) return kept(HOLDS_OTHER_WORK);
    // i18n-exempt: a reason in the log, never shown to a person
    const noGit = "its project's git cannot be read";
    const repository = await gitFolderOf(path).catch(() => null);
    if (!repository) return kept(noGit);
    return withWorktreeFiles(repository, async () => {
      const home = this.homeOf(taskId);
      try {
        await mkdir(this.options.worktreesDir, { recursive: true });
        // Asked again right before the rename, so little can come between.
        if (!(await this.ownsCopy(path, taskId))) return kept(notOwn);
        await rename(path, home);
      } catch (caught) {
        // i18n-exempt: a reason in the log, never shown to a person
        return kept("it could not be moved", caught);
      }
      const entry = await this.entryOf(home, path, taskId);
      try {
        if (!entry) {
          await rename(home, path);
          // i18n-exempt: a reason in the log, never shown to a person
          return kept("something else took its place");
        }
        await this.pointHome(entry, home);
        return home;
      } catch (caught) {
        console.warn(`[workspace] ${path} is now at ${home}, not finished:`, caught);
        return false;
      }
    }).catch((caught) => kept(noGit, caught));
  }

  /** Brings every copy in a chosen folder back among the app's own, where a reset deletes it. */
  async bringAllHome(): Promise<void> {
    for (const { path, taskId } of await this.markedCopies()) await this.bringHome(path, taskId);
  }

  /**
   * Finishes a move a quit cut short with the copy in the data folder and its
   * entry in git still marked and pointed at `path`; answers that path.
   */
  async finishMove(repoDir: string, taskId: string): Promise<string | null> {
    if (!(await this.cutShort(taskId))) return null;
    return withWorktreeFiles(repoDir, async () => {
      const found = await this.cutShort(taskId);
      if (!found) return null;
      await this.pointHome(found.entry, this.homeOf(taskId));
      return found.mark.path;
    });
  }

  /**
   * What `git worktree prune` is for, without its reach: git drops the entry
   * of every worktree whose folder is missing, one of another tool's that is
   * only away included. This drops an entry only when it is not locked, its
   * copy is missing, and the copy was in the app's data folder or is marked
   * as this task's.
   */
  async forgetMissing(repoDir: string, taskId?: string): Promise<void> {
    if (taskId) await this.finishMove(repoDir, taskId);
    const gitFolder = await gitFolderOf(repoDir);
    await withWorktreeFiles(repoDir, async () => {
      for (const entry of await entriesIn(gitFolder)) {
        if (await present(join(entry, "locked"))) continue;
        const link = await namedBy(entry).catch(() => null);
        if (!link || (await present(link))) continue;
        const marked = async () => !!taskId && (await this.markIn(entry))?.task === taskId;
        if ((await this.inDataFolder(link)) || (await marked())) removeAll(entry);
      }
    });
  }

  private homeOf(taskId: string): string {
    return join(this.options.worktreesDir, taskId);
  }

  /** Whether the path lies in the app's data folder, under the name it was given or its real one. */
  async inDataFolder(path: string): Promise<boolean> {
    return [resolve(this.options.dataDir), await this.data()].some((dir) =>
      sameOrInside(resolve(path), dir),
    );
  }

  /** The data folder by its one real path. */
  private data(): Promise<string> {
    return realpath(this.options.dataDir);
  }

  private nameOf(repoDir: string): string {
    const path = resolve(repoDir);
    const known = this.options.projects().find((project) => resolve(project.path) === path);
    return known?.name ?? basename(path);
  }

  /** The folder chosen, or null for the default. */
  private async chosen(): Promise<string | null> {
    let text: string;
    try {
      text = await readFile(this.options.file, "utf8");
    } catch (caught) {
      if ((caught as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error(m.projectsCopiesUnreadable(), { cause: caught });
    }
    try {
      return settingSchema.parse(JSON.parse(text)).folder;
    } catch (caught) {
      throw new Error(m.projectsCopiesUnreadable(), { cause: caught });
    }
  }

  private async save(folder: string | null): Promise<void> {
    const pending = `${this.options.file}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await writeFile(pending, `${JSON.stringify({ version: 1, folder })}\n`, { mode: 0o600 });
      await rename(pending, this.options.file);
    } catch (caught) {
      await rm(pending, { force: true });
      throw caught;
    }
  }

  /** The chosen folder by its one real path, or a refusal in words. */
  private async checkFolder(folder: string): Promise<string> {
    const real = await realpath(folder).catch(() => null);
    if (!real || !(await stat(real).catch(() => null))?.isDirectory())
      throw new Error(m.projectsCopiesMissing({ path: folder }));
    const disk = await this.deviceOf(real);
    if (dirname(real) === real || (await this.deviceOf(dirname(real))) !== disk)
      throw new Error(m.projectsCopiesWholeDisk({ path: folder }));
    if (disk !== (await this.deviceOf(this.options.dataDir)))
      throw new Error(m.projectsCopiesOtherDisk({ path: folder }));
    if (await insideFolder(real, this.options.dataDir))
      throw new Error(m.projectsCopiesInData({ path: folder }));
    const project = await this.projectAround(real);
    if (project) throw new Error(m.projectsCopiesInProject({ path: folder, name: project.name }));
    if (await present(join(real, ".git")))
      throw new Error(m.projectsCopiesIsProject({ path: folder }));
    if (!(await writable(real))) throw new Error(m.projectsCopiesNotWritable({ path: folder }));
    return real;
  }

  /**
   * The folder one project's copies go in, `<folder>/<project's folder name>`,
   * by its one real path. It may exist: another tool's, or a project whose
   * own folder has that name.
   */
  private async parentFor(folder: string, repoDir: string, name: string): Promise<string> {
    const parent = join(folder, basename(resolve(repoDir)));
    let isFolder: boolean;
    try {
      isFolder = (await lstat(parent)).isDirectory();
    } catch (caught) {
      if ((caught as NodeJS.ErrnoException).code === "ENOENT") return parent;
      throw new Error(m.projectsCopiesNotWritable({ path: parent }), { cause: caught });
    }
    if (!isFolder) throw new Error(m.projectsCopiesNotPlain({ name, path: parent }));
    if (await insideFolder(parent, this.options.dataDir))
      throw new Error(m.projectsCopiesInData({ path: parent }));
    if ((await present(join(parent, ".git"))) || (await this.projectAround(parent)))
      throw new Error(m.projectsCopiesProjectThere({ name, path: parent }));
    if ((await this.deviceOf(parent)) !== (await this.deviceOf(this.options.dataDir)))
      throw new Error(m.projectsCopiesOtherDisk({ path: parent }));
    if (!(await writable(parent))) throw new Error(m.projectsCopiesNotWritable({ path: parent }));
    return realpath(parent);
  }

  /** The managed project an existing folder is or lies in. */
  private async projectAround(folder: string): Promise<{ name: string } | null> {
    for (const project of this.options.projects())
      if (await insideFolder(folder, project.path)) return project;
    return null;
  }

  private async deviceOf(path: string): Promise<bigint> {
    return this.options.deviceOf?.(path) ?? (await stat(path, { bigint: true })).dev;
  }

  /** The entry in git of the copy now at `at` when its links and mark name `path` and the task, else null. */
  private async entryOf(at: string, path: string, taskId: string): Promise<string | null> {
    try {
      if (!(await lstat(at)).isDirectory()) return null;
      const entry = await linkOf(at, path);
      if (!entry || (await namedBy(entry)) !== join(path, ".git")) return null;
      const mark = await this.markIn(entry);
      return mark?.task === taskId && mark.path === path ? entry : null;
    } catch {
      return null;
    }
  }

  /** This app's mark in the entry, or null. */
  private async markIn(entry: string): Promise<Mark | null> {
    try {
      const mark = markSchema.parse(JSON.parse(await readFile(join(entry, COPY_MARK), "utf8")));
      return mark.data === (await this.data()) ? mark : null;
    } catch {
      return null;
    }
  }

  private async marksIn(repoDir: string): Promise<{ entry: string; mark: Mark }[]> {
    const found: { entry: string; mark: Mark }[] = [];
    for (const entry of await entriesIn(await gitFolderOf(repoDir))) {
      const mark = await this.markIn(entry);
      if (mark) found.push({ entry, mark });
    }
    return found;
  }

  /** The marked entry of a copy that is in the data folder all the same. */
  private async cutShort(taskId: string): Promise<{ entry: string; mark: Mark } | null> {
    const home = this.homeOf(taskId);
    const entry = await linkOf(home, home);
    const mark = entry && (await this.markIn(entry));
    return mark && mark.task === taskId ? { entry, mark } : null;
  }

  /** Makes the entry an ordinary private copy's again: pointed at `home`, without a mark. */
  private async pointHome(entry: string, home: string): Promise<void> {
    const file = join(entry, "gitdir");
    const line = `${gitPath(join(home, ".git"))}\n`;
    if ((await readFile(file, "utf8")) !== line) writeOver(file, Buffer.from(line));
    await rm(join(entry, COPY_MARK), { force: true });
  }
}

/** The entry in git that the copy at `at` names in its `.git` file, a relative one read from `path`; null for anything else. */
async function linkOf(at: string, path: string): Promise<string | null> {
  try {
    const file = join(at, ".git");
    if (!(await lstat(file)).isFile()) return null;
    const line = /^gitdir: (.+)$/m.exec(await readFile(file, "utf8"))?.[1]?.trim();
    return line ? resolve(path, line) : null;
  } catch {
    return null;
  }
}

/** The `.git` file an entry in git says its copy has. */
async function namedBy(entry: string): Promise<string> {
  const line = (await readFile(join(entry, "gitdir"), "utf8")).trim();
  // i18n-exempt: caught by its callers, never shown to a person
  if (!line) throw new Error(`${entry} names no working copy`);
  return resolve(entry, line);
}

async function entriesIn(gitFolder: string): Promise<string[]> {
  const folder = join(gitFolder, "worktrees");
  const names = await readdir(folder).catch(() => []);
  return names.map((name) => join(folder, name));
}

/** Whether anything is at `path`, a dangling link included; what cannot be told counts as there. */
async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (caught) {
    return !isGone(caught);
  }
}

function isGone(caught: unknown): boolean {
  const { code } = caught as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

function writable(folder: string): Promise<boolean> {
  return access(folder, constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );
}

/** Whether an existing `path` is `folder` or lies in it, by the folders themselves, so a link or letter case hides nothing. */
async function insideFolder(path: string, folder: string): Promise<boolean> {
  let target: BigIntStats;
  let at: string;
  try {
    target = await stat(folder, { bigint: true });
    at = await realpath(path);
  } catch {
    return sameOrInside(resolve(path), resolve(folder));
  }
  for (;;) {
    const here = await stat(at, { bigint: true });
    if (here.dev === target.dev && here.ino === target.ino) return true;
    if (dirname(at) === at) return false;
    at = dirname(at);
  }
}

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}
