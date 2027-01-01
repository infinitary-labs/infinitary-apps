import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { lstat, open, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { servedNumber } from "@shared/i18n/format";
import { handoffLength, MAX_HANDOFF_LENGTH } from "@shared/workTools";
import { Type } from "typebox";
import { callWithSignal, crewmateTool } from "../session/tools";
import { git } from "../workspace/git";

export const RENEW_CONVERSATION_TOOL_NAME = "renew_conversation";

/** A UTF-8 character is at most four bytes, so no longer file can fit. */
const MAX_HANDOFF_BYTES = MAX_HANDOFF_LENGTH * 4;

/**
 * The handoff file, read where the crewmate runs: a regular UTF-8 file that
 * is still inside its evidence folder once links resolve. A file over the
 * limit is refused whole, since a cut handoff would lose what it was for.
 */
export async function readHandoffFile(path: string, dir: string): Promise<string> {
  let root: string;
  let file: string;
  try {
    root = await realpath(dir);
    file = await realpath(resolve(dir, path));
  } catch {
    throw new Error("Refused: the handoff file was not found in your evidence folder.");
  }
  const rel = relative(root, file);
  if (!rel || rel.split(sep)[0] === ".." || isAbsolute(rel))
    throw new Error("Refused: the handoff file must be inside your evidence folder.");
  // Without O_NONBLOCK, opening a pipe waits for a writer that may never come.
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile())
      throw new Error("Refused: the handoff must be a regular file.");
    // One byte past the limit, so a file that grows meanwhile is still bounded.
    const buffer = Buffer.alloc(MAX_HANDOFF_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_HANDOFF_BYTES)
      throw new Error(
        `Refused: the handoff file is over the limit of ${servedNumber(MAX_HANDOFF_LENGTH)} characters. Shorten it.`,
      );
    let text: string;
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      text = decoder.decode(buffer.subarray(0, length));
    } catch {
      throw new Error("Refused: the handoff file must be UTF-8 text.");
    }
    if (!text.trim()) throw new Error("Refused: the handoff file is empty.");
    const characters = handoffLength(text);
    if (characters > MAX_HANDOFF_LENGTH)
      throw new Error(
        `Refused: the handoff file has ${servedNumber(characters)} characters, over the limit of ${servedNumber(MAX_HANDOFF_LENGTH)}. Shorten it.`,
      );
    return text;
  } finally {
    await handle.close();
  }
}

/** A changed path as it stands: a file's content, a link's target, else only that it is no file. */
async function contentDigest(path: string): Promise<string> {
  const info = await lstat(path).catch(() => undefined);
  // i18n-exempt: hashed into the working copy's digest, never read by a person
  if (info?.isSymbolicLink()) return `link ${await readlink(path)}`;
  if (!info?.isFile()) return info ? "other" : "gone";
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * What the working copy holds past its commit, so the home can tell a changed
 * copy from an unchanged one; undefined where the folder is no git repository.
 * A repository it cannot read throws: undefined would excuse it from the limits.
 * It only reads: adding to an index would write objects into the shared
 * repository and run its clean filters.
 */
export async function workingTreeDigest(cwd: string): Promise<string | undefined> {
  const unreadable = (cause: unknown) =>
    // i18n-exempt: a tool answer served to the crew
    new Error("Refused: your working copy could not be read just now. Try again.", { cause });
  // English, so git's answer that no repository is here reads the same on every computer.
  const lookup = git(cwd, ["rev-parse", "--show-toplevel"], { env: { LC_ALL: "C" } });
  const root = await lookup.catch((cause: { stderr?: string }) => {
    if (/^fatal: not a git repository \(or any/m.test(cause.stderr ?? "")) return undefined;
    throw unreadable(cause);
  });
  if (!root) return undefined;
  try {
    const staged = await git(root, ["diff-index", "--cached", "--raw", "-z", "HEAD"])
      // A repository with no commit yet has no HEAD to compare with.
      .catch(() => git(root, ["ls-files", "--stage", "-z"]));
    const changed = await git(root, ["diff-files", "--name-only", "-z"]);
    const untracked = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
    const hash = createHash("sha256").update(staged);
    for (const path of `${changed}\0${untracked}`.split("\0").filter(Boolean))
      hash.update(`\0${path}\0${await contentDigest(join(root, path))}`);
    return hash.digest("hex");
  } catch (cause) {
    throw unreadable(cause);
  }
}

/**
 * The newest commit made in this working copy, so the home can tell a
 * conversation that committed from one that did not. The copy's own HEAD log
 * names it, so work it inherited, checked out, pulled, merged or rebased is
 * none; the pool clears that log before it hands a copy on (`WorktreePool`).
 */
export async function newestCommitMade(cwd: string): Promise<string | undefined> {
  // i18n-exempt: git's own words in a HEAD log, never shown to a person
  const made = "--grep-reflog=^(commit|cherry-pick|revert|am)[ :]";
  const args = ["rev-list", "--walk-reflogs", "--max-count=1", "--no-merges", "-E", made, "HEAD"];
  return (await git(cwd, args).catch(() => "")) || undefined;
}

// i18n-exempt: served to the crew in English
export const RENEW_CONVERSATION_TOOL = crewmateTool({
  name: RENEW_CONVERSATION_TOOL_NAME,
  label: "Renew conversation",
  description:
    "Continue this task in a fresh conversation that starts from your handoff file, only when your instructions or the captain ask for that. Write what you are doing, what is decided, what is open and the next action to a file in your evidence folder, then call this and end your turn.",
  parameters: Type.Object({
    handoff: Type.String({ description: "The handoff file, inside your evidence folder" }),
  }),
  bind: ({ onRenewConversation, evidenceDir, cwd }) => {
    if (!onRenewConversation) return undefined;
    return async (params, signal) => {
      if (!evidenceDir)
        throw new Error("Refused: this task has no evidence folder to hand off from.");
      const handoff = await readHandoffFile(params.handoff, evidenceDir);
      const tree = cwd ? await workingTreeDigest(cwd) : undefined;
      const commit = cwd ? await newestCommitMade(cwd) : undefined;
      return {
        text: await callWithSignal(
          onRenewConversation,
          [{ handoff, ...(tree ? { tree } : {}), ...(commit ? { commit } : {}) }],
          signal,
        ),
      };
    };
  },
});
