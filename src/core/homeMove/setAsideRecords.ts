import { basename, join } from "node:path";
import { claudeSessionFolders } from "../claude/claudeTranscript";
import { kindAt } from "../files/noFollow";
import { ClaudeFiles, sessionIdsIn, textFilesUnder } from "../integrations";
import { PASTED_TEXT_TAG } from "../overflow";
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

/** Where a set-aside record's words are in text, as the live pass finds them (`SavedOutsideData`), with its long outputs. */
const TEXT_FOLDERS = [
  ["firstmate", "sessions"],
  ["firstmate", "claude"],
  ["supervision", "sessions"],
  ["overflow"],
] as const;

/** The text files of a set-aside record; a text the person pasted is their own message and stays. */
export async function recordFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const folder of TEXT_FOLDERS) {
    let at = dir;
    let real = true;
    for (const name of folder) {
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
  return sessionIdsIn(join(dir, "firstmate", "claude"));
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
};

/**
 * The Claude client's own files for conversations set aside on this
 * computer. A move copies them to the new home and leaves these, in every
 * login's folder. One a live record here holds too, such as that of a first
 * mate that came back or a task that still runs here, is that
 * conversation's own and goes by its own pass.
 */
export class LeftClaudeFiles {
  private listed: Promise<ClaudeFiles> | undefined;

  constructor(
    private readonly homeData: string,
    private readonly client: ClaudeClient,
  ) {}

  /** The files of these sessions of a task, or of the first mate with no `taskId`. */
  async of(sessions: Iterable<string>, taskId?: string): Promise<string[]> {
    const files: string[] = [];
    for (const session of new Set(sessions)) {
      if (await this.live(session, taskId)) continue;
      // Listed once, when a folder first needs it: a login holds thousands of project folders.
      this.listed ??= ClaudeFiles.list(claudeSessionFolders(this.client.terminalFolder()));
      files.push(...(await this.listed).filesOf(session));
    }
    return files;
  }

  private async live(session: string, taskId: string | undefined): Promise<boolean> {
    if (session === this.client.currentSession?.()) return true;
    const folders = taskId
      ? [
          ["crewmates", taskId, "sessions"],
          ["work", "tasks", taskId, "sessions"],
        ]
      : [["firstmate", "claude"]];
    for (const folder of folders)
      if (await kindAt(join(this.homeData, ...folder, `${session}.jsonl`))) return true;
    return false;
  }
}
