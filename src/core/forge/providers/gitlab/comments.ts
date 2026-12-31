import type { CommentRelation } from "@shared/pullComments";
import { ForgeError, type ForgePullComments } from "../../forge";
import { BATCH_STORIES_MARKER } from "../../presentationText";
import { OversizedRead } from "./client";

/**
 * A merge request's discussions as the comment wake reads them
 * (`docs/forge.md`, "Comments on a pull request"). GitLab groups notes into
 * discussions: the first note of one opens it, and each later note answers
 * that first note. A note with a `position` is on a line of the change,
 * any other is on the conversation. GitLab's own record of an event
 * (`system`) is no comment. The words are read only to tell the app's own
 * story comment; they never leave this reader.
 */

/**
 * Discussions per page. A page carries every note's words, so a long review
 * is read in small pages, each bounded at `GITLAB_READ_MAX_BYTES`, rather than
 * through the raw tool's 256 KiB limit.
 */
const PAGE = 20;

/** Pages read per reading. GitLab pages discussions before it hides the ones a reader may not see, so a short page can still have a successor: the reading follows the next page it names, and a longer list is unreadable, never taken for complete. */
const PAGES = 50;

/** The page sizes tried, widest first, after a page passes its byte bound. */
const NARROWER = [5, 1];

/** Calls one reading may make once pages shrink, so a long review of huge notes ends. */
const RECOVERY_CALLS = 400;

/** A reading's page or call bound ended; what it had read stands (`readGitLabMergeRequestComments`). */
class ReadBound extends Error {}

/**
 * One page of discussions. A page over its byte bound is read again as the
 * same discussions in narrower pages, so one large note keeps the unrelated
 * ones readable. A single discussion that passes the bound alone cannot be
 * read and is left out: every other one is still read and wakes.
 */
async function readPage(
  list: List,
  mergeRequestPath: string,
  size: number,
  page: number,
  budget: { calls: number; skipped: boolean },
  out: DiscussionRow[],
): Promise<number | null> {
  if (++budget.calls > RECOVERY_CALLS)
    // i18n-exempt: served to the crewmate in the unread wake
    throw new ReadBound("merge request discussions took too many reads");
  try {
    const answer = await list(`${mergeRequestPath}/discussions?per_page=${size}&page=${page}`);
    if (Array.isArray(answer.body)) out.push(...(answer.body as DiscussionRow[]));
    return answer.next;
  } catch (caught) {
    if (!(caught instanceof OversizedRead)) throw caught;
    const narrower = NARROWER.find((candidate) => candidate < size);
    // Alone and still too large: the discussion is skipped, and the next one asked for.
    if (narrower === undefined) {
      budget.skipped = true;
      return page + 1;
    }
    const each = size / narrower;
    for (let part = 0; part < each; part++) {
      // Discussions read before a bound ends the reading stay in `out`.
      const sub = await readPage(
        list,
        mergeRequestPath,
        narrower,
        (page - 1) * each + part + 1,
        budget,
        out,
      );
      // GitLab names no next page after the last: this one's range ended there.
      if (sub === null) return null;
    }
    return page + 1;
  }
}

/** The marker the app's own story comment opens with (`presentationRegionMarkers`). */
const STORY_MARKER = "<!-- infinitary-story:";

/** Developer, the lowest role that may push: Guest and Reporter may not. */
const DEVELOPER = 30;

/** GitLab's REST note author is its basic user: no bot flag, so anyone but the signed-in person is judged by project access. */
type Author = { id?: number; username?: string; name?: string } | null;

type NoteRow = {
  id?: number;
  body?: string;
  system?: boolean;
  author?: Author;
  position?: {
    new_path?: string | null;
    old_path?: string | null;
    new_line?: number | null;
    old_line?: number | null;
  } | null;
};

type DiscussionRow = { id?: string; notes?: NoteRow[] };

/** One page of a GitLab list and the page after it that GitLab names, if any. */
type List = (path: string) => Promise<{ body: unknown; next: number | null }>;

/**
 * Every note not in `seen` (read by an earlier reading), oldest first by id;
 * GitLab's own last-changed time stands still too long to rest on, so
 * `seen` alone keeps a note to one wake. `viewer` reads
 * the signed-in account's id, and `roleOf` an author's effective access
 * level in the project (undefined when none); both are asked only when a
 * note is left to describe, so a reading with nothing new costs the
 * discussion list alone. A refused role lookup counts that author as one who
 * cannot write; one GitLab could not answer for now, or a lapsed sign-in stopped,
 * leaves that author's notes out, for the next reading, and marks this one incomplete.
 */
export async function readGitLabMergeRequestComments(
  list: List,
  mergeRequestPath: string,
  viewer: () => Promise<number | undefined>,
  roleOf: (userId: number) => Promise<number | undefined>,
  seen?: ReadonlySet<number>,
): Promise<ForgePullComments> {
  // Compact facts only: a note's words are dropped as each page arrives, since many large pages can follow.
  const rows: {
    note: NoteRow;
    discussion: string | undefined;
    first: number | undefined;
    story: boolean;
  }[] = [];
  const budget = { calls: 0, skipped: false };
  let incomplete: string | undefined;
  // A bound the next reading cannot get past, unlike an author lookup it retries.
  let leftOut = false;
  let page: number | null = 1;
  const collect = (discussions: DiscussionRow[]) => {
    for (const discussion of discussions) {
      const notes = Array.isArray(discussion.notes) ? discussion.notes : [];
      for (const note of notes)
        rows.push({
          note: { id: note.id, system: note.system, author: note.author, position: note.position },
          discussion: typeof discussion.id === "string" ? discussion.id : undefined,
          first: notes[0]?.id,
          story: isStoryBody(note.body),
        });
    }
  };
  try {
    for (let read = 0; page !== null; read++) {
      if (read === PAGES)
        // i18n-exempt: served to the crewmate in the unread wake
        throw new ReadBound(`merge request discussions run past ${PAGES} pages`);
      const out: DiscussionRow[] = [];
      try {
        page = await readPage(list, mergeRequestPath, PAGE, page, budget, out);
      } finally {
        collect(out);
      }
    }
  } catch (caught) {
    // The notes already read still wake. A later poll starts over from the first page, so the ones past the bound are never reached while it stays this long.
    if (!(caught instanceof ReadBound)) throw caught;
    incomplete = caught.message;
    leftOut = true;
  }
  // A discussion too large alone was left out, so the reading is not complete either.
  if (budget.skipped) {
    // i18n-exempt: served to the crewmate in the unread wake
    incomplete ??= "a merge request discussion is too large to read alone";
    leftOut = true;
  }
  const fresh = rows
    .filter(({ note }) => Number.isSafeInteger(note.id) && note.system !== true)
    .filter(({ note }) => !seen?.has(note.id as number))
    .sort((a, b) => (a.note.id ?? 0) - (b.note.id ?? 0));
  // A list not read to its end is never taken for complete, with notes found or not.
  const tag = (comments: ForgePullComments): ForgePullComments => {
    if (incomplete !== undefined) Object.assign(comments, { incomplete });
    if (leftOut) Object.assign(comments, { leftOut: true as const });
    return comments;
  };
  if (fresh.length === 0) return tag([]);
  const me = await viewer();
  const { roles, unread } = await writeRoles(
    roleOf,
    fresh.map(({ note }) => note.author),
    me,
  );
  // The caller keeps every note it is handed as seen, so a note whose author's relation is unknown is not handed over.
  const described = fresh.filter(
    ({ note }) => note.author?.id === undefined || !unread.has(note.author.id),
  );
  // i18n-exempt: a log line for the watcher
  if (described.length < fresh.length)
    incomplete ??= "a note author's project access could not be read";
  return tag(
    described.map(({ note, discussion, first, story }) => {
      const position = note.position;
      // A note on a line only the old side has is on the old file, which a rename gives another name.
      const oldSide = position?.new_line == null && position?.old_line != null;
      const path = oldSide
        ? (position?.old_path ?? position?.new_path)
        : (position?.new_path ?? position?.old_path);
      const line = position?.new_line ?? position?.old_line;
      return {
        id: note.id as number,
        kind: position ? ("line" as const) : ("comment" as const),
        author: note.author?.username || note.author?.name || "",
        relation: relationOf(note.author, me, roles),
        ...(path ? { path } : {}),
        ...(typeof line === "number" ? { line } : {}),
        ...(first !== undefined && first !== note.id ? { replyTo: first } : {}),
        ...(discussion ? { discussion } : {}),
        ...(story && me !== undefined && note.author?.id === me ? { story: true as const } : {}),
      };
    }),
  );
}

/** A body that opens as the app's own story note or a batch's continuation note; only the signed-in account's counts. */
function isStoryBody(text: string | undefined): boolean {
  const opening = (text ?? "").trimStart();
  return opening.startsWith(STORY_MARKER) || opening.startsWith(BATCH_STORIES_MARKER);
}

function relationOf(
  author: Author | undefined,
  viewer: number | undefined,
  roles: ReadonlyMap<number, boolean>,
): CommentRelation {
  if (author?.id !== undefined && author.id === viewer) return "you";
  return author?.id !== undefined && roles.get(author.id) ? "can-write" : "cannot-write";
}

/** Whether each author other than the viewer may push, and the authors whose access could not be read for now. */
async function writeRoles(
  roleOf: (userId: number) => Promise<number | undefined>,
  authors: (Author | undefined)[],
  viewer: number | undefined,
): Promise<{ roles: Map<number, boolean>; unread: Set<number> }> {
  const ids = new Set<number>();
  for (const author of authors)
    if (author?.id !== undefined && author.id !== viewer) ids.add(author.id);
  const roles = new Map<number, boolean>();
  const unread = new Set<number>();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const level = await roleOf(id);
        roles.set(id, level !== undefined && level >= DEVELOPER);
      } catch (caught) {
        if (!(caught instanceof ForgeError)) throw caught;
        // A refusal is GitLab's answer about them; an unreachable host or a lapsed sign-in is not.
        if (caught.failure === "transient" || caught.failure === "sign-in") unread.add(id);
      }
    }),
  );
  return { roles, unread };
}
