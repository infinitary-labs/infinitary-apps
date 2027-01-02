import { basename, dirname, join } from "node:path";
import { plainFiles } from "../files/noFollow";
import { jsonlFilesIn } from "./sessionReader";

/**
 * The helpers a Claude session started (the client's subagents). The client
 * keeps each one's conversation beside the session's transcript, as
 * `<session id>/subagents/agent-<id>.jsonl`, with a small facts file,
 * `agent-<id>.meta.json`, and the app's copy of the session keeps both
 * under the same names (docs/claude-client.md, "The record"). What else the
 * client puts in that folder, such as its log of model calls, is not copied.
 */
const HELPERS_FOLDER = "subagents";
export const HELPER_CONVERSATION = /^agent-[\w-]+\.jsonl$/;
export const HELPER_FACTS = /^agent-[\w-]+\.meta\.json$/;

/** Where the helpers of a session stand, beside its transcript: the client's or the app's copy of it. */
export function helpersFolder(transcript: string): string {
  return join(dirname(transcript), basename(transcript, ".jsonl"), HELPERS_FOLDER);
}

/** Whether a path in a record, with `/` between folders, is a session's helpers' folder or in it. */
export function inHelpersFolder(name: string): boolean {
  const [session, folder] = name.split("/");
  return Boolean(session) && folder === HELPERS_FOLDER;
}

export type HelperFile = { session: string; kind: "conversation" | "facts" };

/** The helper's file a path in a record names, or undefined for any other file. */
export function helperFile(name: string): HelperFile | undefined {
  const [session, folder, file, ...deeper] = name.split("/");
  if (!session || folder !== HELPERS_FOLDER || !file || deeper.length > 0) return undefined;
  if (HELPER_CONVERSATION.test(file)) return { session, kind: "conversation" };
  return HELPER_FACTS.test(file) ? { session, kind: "facts" } : undefined;
}

/** Every helper's file under a record's folder, by its path there. */
export async function helperNames(dir: string): Promise<string[]> {
  const names = await plainFiles(
    dir,
    (name) => name.split("/").length === 2 && !inHelpersFolder(name),
  );
  return names.filter((name) => helperFile(name) !== undefined);
}

/** How many helpers' conversations a session's record holds and where; undefined when it holds none. */
export function helpersOf(transcript: string): { count: number; folder: string } | undefined {
  const folder = helpersFolder(transcript);
  const count = jsonlFilesIn(folder).filter((file) =>
    HELPER_CONVERSATION.test(basename(file)),
  ).length;
  return count > 0 ? { count, folder } : undefined;
}
