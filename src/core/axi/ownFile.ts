import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { AxiError } from "axi-sdk-js";
import { pathHere } from "../environments/insidePaths";
import { type AxiArguments, quoteArgument } from "./cli";

export type Own = { path: string } | { outside: true };

/**
 * A file or folder a task hands to something the app publishes
 * (docs/axi-commands/files-a-published-call-reads.md): its real path when it
 * is inside one of `folders`, the task's own folders and working copy, each read
 * through every link; `outside` when it is anywhere else, such as a shared
 * temporary folder, where another task may have written it. Throws when nothing
 * is there.
 */
export async function ownFile(path: string, cwd: string, folders: readonly string[]): Promise<Own> {
  // On Windows a crewmate's shell writes `C:\x` as `/c/x`, which Node reads as a folder named c.
  const file = await realpath(resolve(cwd || ".", pathHere(path) ?? path));
  for (const folder of folders) {
    // A folder the task never made holds nothing.
    const root = await realpath(folder).catch(() => undefined);
    if (root === undefined) continue;
    const inside = relative(root, file);
    if (inside !== "" && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
      return { path: file };
  }
  return { outside: true };
}

/** Why it was refused, naming what passes. */
export function outsideWords(label: string, path: string): string {
  // i18n-exempt: served to the crew in English
  return `${label} refused: ${path} is outside this task's own folders and working copy, so another task may have written it, and this command publishes what it reads. Write it again in your temporary folder, which $TMPDIR names, or your working copy, and name it there`;
}

/**
 * Where a flag's file is read from: a relative path from `cwd`, and, for a verb that publishes what
 * it is given, only what `own` found in the task's own folders and working copy (`judgedFiles`).
 */
export type FileSource = { cwd: string; own?: ReadonlyMap<string, Own | undefined> };

/**
 * Each path a call's flags may name, judged before the call is read: every flag's value as it is
 * and, after an `@`, without it. `undefined` is one that is not there, as an inline value is.
 */
export async function judgedFiles(
  flags: AxiArguments["flags"],
  cwd: string,
  folders: readonly string[],
): Promise<ReadonlyMap<string, Own | undefined>> {
  const named = Object.values(flags)
    .flat()
    .filter((value) => typeof value === "string")
    .flatMap((value) => (value.startsWith("@") ? [value, value.slice(1)] : [value]));
  return new Map(
    await Promise.all(
      named.map(
        async (path) => [path, await ownFile(path, cwd, folders).catch(() => undefined)] as const,
      ),
    ),
  );
}

/** The path to read for `rawPath`. Throws for one that is not there, and refuses one outside. */
export function fileToRead(rawPath: string, { cwd, own }: FileSource, label: string): string {
  if (!own) return resolve(cwd || ".", rawPath);
  const found = own.get(rawPath);
  // i18n-exempt: its caller says it in its own words
  if (!found) throw new Error("No such file.");
  if ("outside" in found)
    // i18n-exempt: served to the crew in English
    throw new AxiError(outsideWords(`${label} file`, quoteArgument(rawPath)), "REFUSED");
  return found.path;
}
