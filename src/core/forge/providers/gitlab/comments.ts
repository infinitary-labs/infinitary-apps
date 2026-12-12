import type { CommentRelation } from "@shared/pullComments";
import { ForgeError, type ForgePullComment } from "../../forge";
import { BATCH_STORIES_MARKER } from "../../presentationText";

/**
 * A merge request's discussions as the comment wake reads them
 * (`docs/forge.md`, "Comments on a pull request"). GitLab groups notes into
 * discussions: the first note of one opens it, and each later note answers
 * that first note. A note with a `position` is on a line of the change,
 * any other is on the conversation. GitLab's own record of an event
 * (`system`) is no comment. The words are read only to tell the app's own
 * story comment; they never leave this reader.
 */

const PAGE = 100;

/** Pages read per reading. GitLab pages discussions before it hides the ones a reader may not see, so a short page can still have a successor: the reading follows the next page it names, and a longer list is unreadable, never taken for complete. */
const PAGES = 50;

/** The marker the app's own story comment opens with (`presentationRegionMarkers`). */
const STORY_MARKER = "<!-- infinitary-story:";

/** Developer, the lowest role that may push: Guest and Reporter may not. */
const DEVELOPER = 30;

type Author = { id?: number; username?: string; name?: string; bot?: boolean } | null;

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
  created_at?: string;
  updated_at?: string;
};

type DiscussionRow = { id?: string; notes?: NoteRow[] };

/** One page of a GitLab list and the page after it that GitLab names, if any. */
type List = (path: string) => Promise<{ body: unknown; next: number | null }>;

/**
 * The notes changed at or after `since`, oldest first by id, leaving out
 * those in `seen`, which an earlier reading already read. `viewer` reads
 * the signed-in account's id, and `roleOf` an author's effective access
 * level in the project (undefined when none); both are asked only when a
 * note is left to describe, so a reading with nothing new costs the
 * discussion list alone. A refused or failed role lookup counts that author
 * as one who cannot write.
 */
export async function readGitLabMergeRequestComments(
  list: List,
  mergeRequestPath: string,
  viewer: () => Promise<number | undefined>,
  roleOf: (userId: number) => Promise<number | undefined>,
  since?: string,
  seen?: ReadonlySet<number>,
): Promise<ForgePullComment[]> {
  const rows: { note: NoteRow; discussion: string | undefined; first: number | undefined }[] = [];
  let page: number | null = 1;
  for (let read = 0; page !== null; read++) {
    if (read === PAGES)
      throw new ForgeError("transient", `merge request discussions run past ${PAGES} pages`);
    const answer = await list(`${mergeRequestPath}/discussions?per_page=${PAGE}&page=${page}`);
    const discussions = Array.isArray(answer.body) ? (answer.body as DiscussionRow[]) : [];
    for (const discussion of discussions) {
      const notes = Array.isArray(discussion.notes) ? discussion.notes : [];
      for (const note of notes)
        rows.push({
          note,
          discussion: typeof discussion.id === "string" ? discussion.id : undefined,
          first: notes[0]?.id,
        });
    }
    page = answer.next;
  }
  const fresh = rows
    .filter(({ note }) => Number.isSafeInteger(note.id) && note.system !== true)
    .filter(({ note }) => {
      const changed = note.updated_at ?? note.created_at;
      return !since || (changed !== undefined && Date.parse(changed) >= Date.parse(since));
    })
    .filter(({ note }) => !seen?.has(note.id as number))
    .sort((a, b) => (a.note.id ?? 0) - (b.note.id ?? 0));
  if (fresh.length === 0) return [];
  const me = await viewer();
  const roles = await writeRoles(
    roleOf,
    fresh.map(({ note }) => note.author),
    me,
  );
  return fresh.map(({ note, discussion, first }) => {
    const position = note.position;
    const path = position?.new_path ?? position?.old_path;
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
      ...(isStory(note, me) ? { story: true as const } : {}),
    };
  });
}

/** A bot only where GitLab says so: a name is no proof, and anyone else is judged by their project access. */
function isBot(author: Author | undefined): boolean {
  return author?.bot === true;
}

/** The app's own story note or a batch's continuation note, written under the signed-in account. */
function isStory(note: NoteRow, viewer: number | undefined): boolean {
  if (viewer === undefined || note.author?.id !== viewer) return false;
  const body = note.body ?? "";
  return body.includes(STORY_MARKER) || body.trimStart().startsWith(BATCH_STORIES_MARKER);
}

/**
 * The files one commit changes, for routing a batch's line note to its
 * change: the paths of the commit's diff, new and old.
 */
export async function readGitLabCommitFiles(
  list: List,
  projectPath: string,
  sha: string,
): Promise<string[]> {
  const files = new Set<string>();
  let page: number | null = 1;
  for (let read = 0; page !== null; read++) {
    if (read === PAGES) throw new ForgeError("transient", `commit ${sha} changes too many files`);
    const answer = await list(
      `${projectPath}/repository/commits/${encodeURIComponent(sha)}/diff?per_page=${PAGE}&page=${page}`,
    );
    if (!Array.isArray(answer.body))
      throw new ForgeError("transient", `the files commit ${sha} changes could not be read`);
    for (const entry of answer.body as { new_path?: unknown; old_path?: unknown }[])
      for (const path of [entry.new_path, entry.old_path])
        if (typeof path === "string" && path) files.add(path);
    page = answer.next;
  }
  return [...files];
}

function relationOf(
  author: Author | undefined,
  viewer: number | undefined,
  roles: ReadonlyMap<number, boolean>,
): CommentRelation {
  if (isBot(author)) return "bot";
  if (author?.id !== undefined && author.id === viewer) return "you";
  return author?.id !== undefined && roles.get(author.id) ? "can-write" : "cannot-write";
}

async function writeRoles(
  roleOf: (userId: number) => Promise<number | undefined>,
  authors: (Author | undefined)[],
  viewer: number | undefined,
): Promise<Map<number, boolean>> {
  const ids = new Set<number>();
  for (const author of authors)
    if (author?.id !== undefined && author.id !== viewer && !isBot(author)) ids.add(author.id);
  const roles = new Map<number, boolean>();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const level = await roleOf(id);
        roles.set(id, level !== undefined && level >= DEVELOPER);
      } catch (caught) {
        // A person with no membership is a 404; any other failure leaves them as one who cannot write.
        if (!(caught instanceof ForgeError)) throw caught;
      }
    }),
  );
  return roles;
}
