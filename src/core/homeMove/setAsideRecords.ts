import { basename, join, relative, sep } from "node:path";
import { claudeSessionFolders } from "../claude/claudeTranscript";
import { kindAt } from "../files/noFollow";
import { ClaudeFiles, sessionIdsIn, textFilesUnder } from "../integrations";
import { PASTED_TEXT_TAG } from "../overflow";
import { appPathsFor, crewmateSessionsDir, firstmateConversationDirs } from "../paths";
import { MOVED_AWAY_DIR } from "./record";
import { foldersIn } from "./setAsideTasks";

/** A first mate's own record a move, join or takeover set aside, which no first mate opens where it is. */
export type SetAsideRecord = {
  /** Tells it from a task's folder (`SetAsideTask`). */
  taskId?: undefined;
  dir: string;
  /** Its place under `moved-away/`, by `/`, apart from every task's (`SetAsideTask.at`). */
  at: string;
};

/**
 * A Claude conversation a task that moved to another computer may have left
 * on this one: the client's own files are all of it that stays, since the
 * task's folder went with it.
 */
export type LeftConversation = {
  taskId: string;
  session: string;
  ranAt: number;
  dir?: undefined;
  /** Its name in what a pass keeps, apart from every folder's under `moved-away/`. */
  at: string;
};

/** Whose sessions are asked about: a task's, a first mate's without one, or the one a moved task left. */
type SessionsOf = { taskId?: string | undefined; session?: string | undefined };

/**
 * Every first mate's record set aside under a main data folder: the one a
 * move's folder holds (`setAsideRecord`), and what was made again in its
 * place before that move was undone (`restoreAside`).
 */
export async function setAsideRecords(homeData: string): Promise<SetAsideRecord[]> {
  const away = join(homeData, MOVED_AWAY_DIR);
  const found: SetAsideRecord[] = [];
  for (const move of await foldersIn(away)) {
    const made = (await foldersIn(join(away, move))).includes("made-since");
    for (const place of made ? [[move], [move, "made-since"]] : [[move]])
      found.push({ dir: join(away, ...place), at: [...place, "firstmate"].join("/") });
  }
  return found;
}

/** The text files of a set-aside record: its conversations and long outputs. A text the person pasted is their own message and stays. */
export async function recordFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  const paths = appPathsFor(dir);
  for (const folder of [...firstmateConversationDirs(paths), paths.overflowDir]) {
    let at = dir;
    let real = true;
    for (const name of relative(dir, folder).split(sep)) {
      at = join(at, name);
      real &&= (await kindAt(at)) === "folder";
    }
    if (real)
      files.push(
        ...textFilesUnder(at).filter((file) => !basename(file).startsWith(`${PASTED_TEXT_TAG}-`)),
      );
  }
  return files;
}

/** The Claude sessions a set-aside record holds copies of. */
export function recordSessions(dir: string): string[] {
  return sessionIdsIn(appPathsFor(dir).firstmateClaudeDir);
}

/** The Claude client on this computer, as a pass over what was set aside needs it. */
export type ClaudeClient = {
  /** The terminal's Claude folder; each account's own is beside it. */
  terminalFolder: () => string;
  /**
   * The session the first mate living here is in, which its record may hold
   * no copy of yet; absent where none lives.
   */
  currentSession?: () => string | null;
  /**
   * Whether the first mate living here cleans this task's conversation on
   * this computer; absent where none lives. For a task that runs on another
   * computer it asks that one, and its folder here is only a copy.
   */
  cleansHere?: (taskId: string) => boolean;
  /**
   * The sessions a task's conversation here is in, or can open again, asked
   * for a conversation the task left here when it moved: its other sessions
   * no run opens any more, though the task runs here again.
   */
  openHere?: (taskId: string) => readonly string[];
  /** Whether a first mate lives here or is arriving, whose own app then cleans; absent where the pass is that app's. */
  firstMateHere?: () => boolean;
};

/**
 * The Claude client's own files for conversations set aside on this
 * computer, and for those of tasks that moved to another one. Neither move
 * takes them away, and they stand in every login's folder. One live here
 * too, such as that of a first mate that came back or a task that runs
 * here, is left to that conversation's own pass.
 */
export class LeftClaudeFiles {
  private listed: Promise<ClaudeFiles> | undefined;

  constructor(
    private readonly homeData: string,
    private readonly client: ClaudeClient,
  ) {}

  async of(sessions: readonly string[]): Promise<string[]> {
    const files: string[] = [];
    for (const session of new Set(sessions)) {
      // Listed once, when a folder first needs it: a login holds thousands of project folders.
      this.listed ??= ClaudeFiles.list(claudeSessionFolders(this.client.terminalFolder()));
      files.push(...(await this.listed).filesOf(session));
    }
    return files;
  }

  /** The sessions among these that are live here, whose files their own pass cleans. */
  live(sessions: readonly string[], { taskId, session }: SessionsOf): string[] {
    if (sessions.length === 0) return [];
    if (taskId !== undefined && session !== undefined) {
      const open = this.client.openHere?.(taskId) ?? [];
      return sessions.filter((each) => open.includes(each));
    }
    const paths = appPathsFor(this.homeData);
    const folders =
      taskId === undefined
        ? [paths.firstmateClaudeDir]
        : [
            ...(this.client.cleansHere?.(taskId) ? [crewmateSessionsDir(paths, taskId)] : []),
            join(this.homeData, "work", "tasks", taskId, "sessions"),
          ];
    const held = new Set(folders.flatMap((folder) => sessionIdsIn(folder)));
    const current = this.client.currentSession?.();
    return sessions.filter((each) => each === current || held.has(each));
  }

  /** Whether files read for these sessions may no longer be written, asked with nothing between it and the write. */
  taken(sessions: readonly string[], of: SessionsOf): boolean {
    return this.client.firstMateHere?.() === true || this.live(sessions, of).length > 0;
  }
}
