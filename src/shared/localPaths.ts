import { trimTrailingUrlPunctuation } from "./linkify";

/**
 * Local paths written as words (`/Users/me/report.pdf`, `~/Downloads`,
 * `C:\Users\me`): which stretches of words could name a file or folder on
 * the computer whose window shows them, and how words split at the ones that
 * do. Only the window's host knows which candidates exist
 * (`inf:app:local-paths`), so a path links only once its host has said so,
 * and a press only shows it in the system's file browser
 * (`inf:app:reveal-path`), never opens or runs it.
 *
 * The card frame's bridge splits a body's words with its own twin of
 * `splitLocalPaths` (`linkPaths`, src/shared/plugins/frameLinkScript.ts),
 * which reads `LOCAL_PATH_BEFORE` and `LOCAL_PATH_AFTER` below.
 */

/** The longest path the window asks about or shows in its folder. */
export const LOCAL_PATH_MAX = 1_024;

/** The most candidates one ask carries; the rest stay words. */
export const LOCAL_PATHS_ASKED_MAX = 200;

/**
 * A folder name may hold a space ("Application Support"), so a candidate
 * runs on past up to this many spaces, each a place it may end.
 */
const SPACES_PER_PATH_MAX = 8;

/**
 * What may stand right before a path: words around it, never a letter, a
 * digit or a scheme's colon. A tag's end counts, so a card body's markup
 * offers the path an element holds whole (`<code>/Users/me</code>`), and a
 * tag's start does not, so a closing tag (`</p>`) offers none.
 */
export const LOCAL_PATH_BEFORE = " \t\n\r\"'`([{>=,;";

/** What may stand right after a path, so `/tmp/a` never links inside `/tmp/ab`. */
export const LOCAL_PATH_AFTER = " \t\n\r\"'`)]}>.,;:!?";

/** What ends a candidate outright: a line break or a mark no path in words carries. */
const ENDS = "\n\r\t\"'`<>|";

const START = /(~\/|\/|[A-Za-z]:\\)(?=[^\s/\\])/g;

export type LocalPathPart = { type: "text"; value: string } | { type: "path"; value: string };

function startsAt(text: string, at: number): boolean {
  return at === 0 || LOCAL_PATH_BEFORE.includes(text[at - 1] ?? "");
}

function endsAt(text: string, at: number): boolean {
  return at >= text.length || LOCAL_PATH_AFTER.includes(text[at] ?? "");
}

/**
 * Every stretch of `text` that may be a local path, as written: from each
 * place a path may start, the stretch up to each space within the next few,
 * and up to the end of its line, each without the punctuation that ends a
 * sentence around it. A stretch shorter than two characters after its root
 * is not one, so a lone `/` stays words.
 */
export function localPathCandidates(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(START)) {
    const start = match.index ?? 0;
    if (!startsAt(text, start)) continue;
    let spaces = 0;
    let at = start + match[0].length;
    const add = (end: number) => {
      const { url } = trimTrailingUrlPunctuation(text.slice(start, end));
      if (url.length > match[0].length && url.length <= LOCAL_PATH_MAX) found.add(url);
    };
    for (; at < text.length && at - start <= LOCAL_PATH_MAX; at += 1) {
      const char = text[at] ?? "";
      if (ENDS.includes(char)) break;
      if (char !== " ") continue;
      add(at);
      spaces += 1;
      if (spaces > SPACES_PER_PATH_MAX) break;
    }
    if (spaces <= SPACES_PER_PATH_MAX) add(at);
    if (found.size >= LOCAL_PATHS_ASKED_MAX) break;
  }
  return [...found].slice(0, LOCAL_PATHS_ASKED_MAX);
}

/**
 * `text` split at the paths `known` names, the longest first where two
 * start at one place, each only where it starts and ends as a path in
 * words does (`LOCAL_PATH_BEFORE`, `LOCAL_PATH_AFTER`).
 */
export function splitLocalPaths(text: string, known: readonly string[]): LocalPathPart[] {
  if (known.length === 0) return text ? [{ type: "text", value: text }] : [];
  const longestFirst = [...known].sort((one, other) => other.length - one.length);
  const parts: LocalPathPart[] = [];
  let cursor = 0;
  let at = 0;
  while (at < text.length) {
    const path = startsAt(text, at)
      ? longestFirst.find((each) => text.startsWith(each, at) && endsAt(text, at + each.length))
      : undefined;
    if (!path) {
      at += 1;
      continue;
    }
    if (at > cursor) parts.push({ type: "text", value: text.slice(cursor, at) });
    parts.push({ type: "path", value: path });
    at += path.length;
    cursor = at;
  }
  if (cursor < text.length) parts.push({ type: "text", value: text.slice(cursor) });
  return parts;
}
