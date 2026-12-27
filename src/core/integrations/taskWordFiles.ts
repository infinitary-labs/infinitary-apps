import { join } from "node:path";
import { entriesOf, kindAt } from "../files/noFollow";
import { answersDir } from "../session/answerFiles";
import { keptFolderName, readKeptIndex } from "../tasks/keptFilesFolder";
import { COMMAND_OUTPUT_DIR_NAME } from "../tasks/keptFilesStore";
import { TEMP_DIR_NAME } from "../tasks/taskTemp";
import { textFilesUnder } from "./outsideDataFiles";

/**
 * Which files of a task's folder can hold words from outside, in one list
 * for every pass that replaces them (docs/task-retention.md, "Words from
 * outside"): over the live folders (`SavedOutsideData` at the home,
 * `SessionHost` on a computer that runs work) and over those a move or a
 * join set aside (`SetAsideWords`). A file its crewmate made is none of them.
 */

/**
 * What a computer that runs work keeps for its home beside a conversation,
 * until the home answers: a steer no turn read (`turn_ended`), and the end
 * of a finished background command's output (`PlacedJob.exit`). While the
 * task lives there each has a writer that holds it in memory too, so only
 * that writer replaces words in it (`SessionHostOutside`).
 */
const UNANSWERED_FILES = ["outbox.jsonl", "jobs.json"];

/** Every text file words from outside can be in, in the folder of a task nothing runs in. */
export async function taskWordFiles(dir: string): Promise<string[]> {
  const files = [
    ...textFilesUnder(join(dir, "sessions")),
    ...textFilesUnder(join(dir, "placed")),
    ...(await savedOutputs(dir)),
  ];
  for (const name of UNANSWERED_FILES) {
    const file = join(dir, name);
    if ((await kindAt(file)) === "file") files.push(file);
  }
  return files;
}

/**
 * The outputs saved apart from a task's conversation: a command's, a long
 * tool answer's, and those of the Claude client's background commands. A
 * running command may still write its own.
 */
export async function savedOutputs(dir: string): Promise<string[]> {
  const temp = join(dir, TEMP_DIR_NAME);
  return [
    ...textFilesUnder(join(dir, COMMAND_OUTPUT_DIR_NAME)),
    ...textFilesUnder(answersDir(temp)),
    ...(await clientOutputs(temp)),
  ];
}

/** The folder each closed task's working files are kept in, by task, read once for a pass (docs/task-retention.md, "Keeping working files longer"). */
export function keptTaskFolders(keptDir: string): ReadonlyMap<string, readonly string[]> {
  const folders = new Map<string, string[]>();
  for (const { taskId, key } of readKeptIndex(keptDir).values())
    folders.set(taskId, [...(folders.get(taskId) ?? []), join(keptDir, keptFolderName(key))]);
  return folders;
}

/**
 * What those folders hold of the saved outputs: the client's scratch moves
 * there with the task's temporary folder, and one more such folder stands
 * beside it for each later close.
 */
export async function keptOutputs(folders: readonly string[] = []): Promise<string[]> {
  const found: string[] = [];
  for (const kept of folders)
    for (const name of await foldersIn(kept))
      if (name.startsWith(TEMP_DIR_NAME)) found.push(...(await clientOutputs(join(kept, name))));
  return found;
}

/**
 * What the Claude client keeps of its background commands' output, in the
 * scratch a crewmate's session gives it (docs/claude-client.md):
 * `claude-<uid>/<project>/<session>/tasks`, or `claude/...` on Windows, which
 * has no such number.
 */
async function clientOutputs(temp: string): Promise<string[]> {
  const found: string[] = [];
  for (const scratch of await foldersIn(temp)) {
    if (scratch !== "claude" && !scratch.startsWith("claude-")) continue;
    for (const project of await foldersIn(join(temp, scratch)))
      for (const session of await foldersIn(join(temp, scratch, project)))
        found.push(...textFilesUnder(join(temp, scratch, project, session, "tasks")));
  }
  return found;
}

async function foldersIn(dir: string): Promise<string[]> {
  return (await entriesOf(dir)).filter(({ kind }) => kind === "folder").map(({ name }) => name);
}
