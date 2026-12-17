import { BATCH_STORIES_MARKER, presentationMarkdownText } from "../forge";

/**
 * The most characters a host keeps in a pull request's description and in
 * one comment on it (`presentationBodyLimit`, `presentationCommentLimit`).
 * A comment limit of 0 is a host the app writes no comments on.
 */
export type BatchLimits = { description: number; comment: number };

/**
 * A change of the batch, in its order, with its story when it could be written and the
 * words its own pull request would carry around that story (`ChangePresentation.projectText`).
 */
export type BatchEntry = { title: string; region?: string; projectText?: string };

export type BatchDescription = {
  body: string;
  /** The app's own comments that carry the stories the description cannot hold, in order. */
  comments: string[];
  /**
   * The changes, by their place in the batch, whose story the description had no room left for
   * beside the others', on a host the app writes no comments on.
   */
  unplaced: number[];
  /**
   * The changes, by their place in the batch, whose story alone is longer than the place left
   * for it holds: a comment of its own, or on a host without the app's comments, the
   * description beside the list. This batch cannot carry it.
   */
  tooLong: number[];
};

/** The words a batch of several writes around its stories where the project lives, from one owner. */
export const BATCH_DESCRIPTION_WORDS = {
  opening: (changes: number) =>
    `This pull request carries ${changes} approved changes as one batch. Each merges as its own commit, in this order:`,
  continued: (stories: number) =>
    stories === 1
      ? "The story of one of these changes did not fit in this description, so it follows in a comment below."
      : `The stories of ${stories} of these changes did not fit in this description, so they follow in order in comments below.`,
  // i18n-exempt: written where the project lives, in the project's own language like the stories beside it
  trial: (title: string) =>
    `The last of them, "${title}", is a fix for checks that failed on the others, and it is not approved yet: these checks run with it first. Approved at this version once they pass, the batch merges as it is.`,
  // i18n-exempt: written where the project lives, in the project's own language like the stories beside it
  outside: (changes: readonly string[]) =>
    `${changes.length === 1 ? `${changes[0]} comes` : `${changes.join(", ")} come`} from outside this project and ${changes.length === 1 ? "goes" : "go"} in with ${changes.length === 1 ? "its author's" : "their authors'"} own commits unchanged, under a merge commit, so ${changes.length === 1 ? "it reads" : "they read"} merged once this pull request merges.`,
  // i18n-exempt: written where the project lives, in the project's own language like the stories beside it
  generatedKept: (changes: readonly { title: string; files: readonly string[] }[]) =>
    `${changes
      .map(
        (change) => `"${change.title}" (${change.files.map((file) => `\`${file}\``).join(", ")})`,
      )
      .join(
        ", ",
      )} clashed with the batch only in files this project marks generated, so ${changes.length === 1 ? "its files keep" : "their files keep"} the batch's copy here and the project's generated commit writes them again.`,
  part: (part: number, parts: number) =>
    parts === 1
      ? "Stories of this batch's changes that did not fit in its description."
      : `Stories of this batch's changes that did not fit in its description, part ${part} of ${parts}.`,
} as const;

/** A batch's changes as a list, in order: in its description and in its squash commit's message. */
export const batchList = (entries: readonly Pick<BatchEntry, "title">[]) =>
  entries.map((entry) => `- ${entry.title}`).join("\n");

/**
 * The merged words from the changes' own pull requests (`ChangePresentation.projectText`)
 * for a batch of several: issue-reference lines go above the batch opening sentence, and
 * all other lines go after the list of changes.
 */
export type BatchProjectText = { references: string; body: string };

/**
 * A standalone issue-reference line (closing or reference keyword plus an issue id or URL),
 * matched outside fenced code blocks so prose and key-value fields stay in the body.
 */
const ISSUE_REF_LINE =
  /^(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|part of|relates? to)\s*:?\s*(?:[a-z0-9._-]+\/[a-z0-9._-]+)?(?:#\d+|[A-Z][A-Z0-9]+-\d+|https?:\/\/\S+)(?:[\s,;.:].*)?$/i;

const CHECKLIST_ITEM = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.+)$/;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/;

type ChecklistEntry = {
  kind: "check";
  prefix: string;
  afterBox: string;
  ticked: boolean;
  base: string;
  notes: string[];
};
type OutputEntry = { kind: "plain"; raw: string } | ChecklistEntry;

/** When `shorter` is a checklist label prefix of `longer` at a note boundary, returns the note text. */
function splitChecklistNote(shorter: string, longer: string): string | null {
  if (longer === shorter) return "";
  if (!longer.startsWith(shorter)) return null;
  const rest = longer.slice(shorter.length);
  if (!/^(?:\s+|\.\s+|:\s*|\s*[—–-]\s+|\s*\()/.test(rest)) return null;
  return rest.replace(/^(?:\.\s+|:\s*|\s*[—–-]\s+|\s+)/, "").trim();
}

/**
 * When two checklist lines share the same template label before a note delimiter
 * (sentence end, parenthetical, dash, or multi-word colon), returns the shared base and each note.
 */
function sharedChecklistBase(
  a: string,
  b: string,
): { base: string; noteA: string; noteB: string } | null {
  const max = Math.min(a.length, b.length);
  let common = 0;
  while (common < max && a[common] === b[common]) common += 1;
  const prefix = a.slice(0, common);
  const rules: { pattern: RegExp; keepPunct?: boolean; paren?: boolean; colon?: boolean }[] = [
    { pattern: /[.?!]\s+/, keepPunct: true },
    { pattern: /\s+\(/, paren: true },
    { pattern: /\s+[—–-]\s+/ },
    { pattern: /:\s+/, keepPunct: true, colon: true },
  ];
  for (const rule of rules) {
    const match = rule.pattern.exec(prefix);
    if (!match || match.index === undefined) continue;
    const at = match.index;
    const base = rule.keepPunct ? prefix.slice(0, at + 1) : prefix.slice(0, at).trimEnd();
    if (!base) continue;
    // A single-word prefix before a colon (such as "Tests: unit" vs "Tests: e2e") is too broad.
    if (rule.colon && !/\s/.test(base.slice(0, -1))) continue;
    const noteStart = rule.paren ? at + match[0].length - 1 : at + match[0].length;
    const noteA = a.slice(noteStart).trim();
    const noteB = b.slice(noteStart).trim();
    if (noteA && noteB && noteA !== noteB) return { base, noteA, noteB };
  }
  return null;
}

function addNote(entry: ChecklistEntry, note: string): void {
  const cleaned = note.trim();
  if (cleaned && !entry.notes.includes(cleaned)) entry.notes.push(cleaned);
}

function formatChecklist(entry: ChecklistEntry): string {
  const head = `${entry.prefix}${entry.ticked ? "x" : " "}${entry.afterBox}${entry.base}`;
  if (entry.notes.length === 0) return head;
  if (entry.notes.length === 1) return `${head} ${entry.notes[0]}`;
  const allParen = entry.notes.every((note) => note.startsWith("(") && note.endsWith(")"));
  if (allParen) return `${head} ${entry.notes.join(" ")}`;
  const endDot = entry.notes.some((note) => note.endsWith("."));
  const joined = entry.notes.map((note) => note.replace(/\.$/, "")).join("; ");
  return `${head} ${joined}${endDot ? "." : ""}`;
}

/**
 * The words the changes' own pull requests would carry around their stories, such as a
 * project's required description lines, its template or the issues a change closes, as
 * issue references above the batch opening sentence plus one body text after the list, in
 * the changes' order. A line an earlier change already gave is left out, so a line each
 * change carries once appears once; matching checklist items collapse to one line, ticked
 * when at least one change ticked it and keeping distinct appended reasons. Lines that
 * differ only in trailing spaces are one line. Blank lines only separate, so none leads,
 * trails or follows another.
 */
export function batchProjectText(texts: readonly (string | undefined)[]): BatchProjectText {
  const seenRefs = new Set<string>();
  const references: string[] = [];
  const earlierPlain = new Set<string>();
  const earlierChecks: ChecklistEntry[] = [];
  const entries: OutputEntry[] = [];

  const gap = () => {
    const last = entries.at(-1);
    if (entries.length > 0 && !(last?.kind === "plain" && last.raw === ""))
      entries.push({ kind: "plain", raw: "" });
  };

  for (const text of texts) {
    const own = (text ?? "").split(/\r?\n/);
    const ownChecks: {
      index: number;
      prefix: string;
      afterBox: string;
      ticked: boolean;
      text: string;
    }[] = [];
    const ownRefIndices = new Set<number>();

    let fence: { char: string; len: number } | null = null;
    for (const [index, line] of own.entries()) {
      const trimmed = line.trimEnd();
      const fenceMatch = FENCE_LINE.exec(trimmed);
      if (fenceMatch) {
        const marker = fenceMatch[1] as string;
        if (!fence) fence = { char: marker[0] as string, len: marker.length };
        else if (
          marker[0] === fence.char &&
          marker.length >= fence.len &&
          trimmed.trim() === marker
        )
          fence = null;
        continue;
      }
      if (fence) continue;
      if (ISSUE_REF_LINE.test(trimmed)) {
        ownRefIndices.add(index);
        if (!seenRefs.has(trimmed)) {
          seenRefs.add(trimmed);
          references.push(trimmed);
        }
        continue;
      }
      const checkMatch = CHECKLIST_ITEM.exec(trimmed);
      if (checkMatch) {
        ownChecks.push({
          index,
          prefix: checkMatch[1] as string,
          afterBox: checkMatch[3] as string,
          ticked: checkMatch[2] !== " ",
          text: checkMatch[4] as string,
        });
      }
    }

    // Match this change's checklist items against earlier changes' items: exact base first,
    // then prefix/shared-base, claiming each earlier item at most once per change.
    const claimed = new Set<ChecklistEntry>();
    const matched = new Map<number, ChecklistEntry>();
    for (const item of ownChecks) {
      const exact = earlierChecks.find(
        (existing) => !claimed.has(existing) && existing.base === item.text,
      );
      if (exact) {
        claimed.add(exact);
        matched.set(item.index, exact);
        exact.ticked = exact.ticked || item.ticked;
      }
    }
    const checkByIndex = new Map(ownChecks.map((item) => [item.index, item]));
    for (const item of ownChecks) {
      if (matched.has(item.index)) continue;
      // Prefer prefix match (either existing.base prefixes item.text or vice versa).
      let found: ChecklistEntry | undefined;
      for (const existing of earlierChecks) {
        if (claimed.has(existing)) continue;
        const noteFromItem = splitChecklistNote(existing.base, item.text);
        if (noteFromItem !== null) {
          // Guard against two items in this change sharing existing.base as a prefix.
          const ambiguous = ownChecks.some(
            (other) => other !== item && splitChecklistNote(existing.base, other.text) !== null,
          );
          if (ambiguous) continue;
          existing.ticked = existing.ticked || item.ticked;
          addNote(existing, noteFromItem);
          found = existing;
          break;
        }
        const noteFromExisting = splitChecklistNote(item.text, existing.base);
        if (noteFromExisting !== null) {
          const ambiguous = earlierChecks.some(
            (other) => other !== existing && splitChecklistNote(item.text, other.base) !== null,
          );
          if (ambiguous) continue;
          const prevNotes = existing.notes;
          existing.base = item.text;
          existing.notes = [];
          addNote(existing, noteFromExisting);
          for (const prev of prevNotes) addNote(existing, prev);
          existing.ticked = existing.ticked || item.ticked;
          found = existing;
          break;
        }
      }
      if (!found) {
        for (const existing of earlierChecks) {
          if (claimed.has(existing)) continue;
          const shared = sharedChecklistBase(existing.base, item.text);
          if (!shared) continue;
          const ambiguousOwn = ownChecks.some(
            (other) => other !== item && splitChecklistNote(shared.base, other.text) !== null,
          );
          const ambiguousEarlier = earlierChecks.some(
            (other) => other !== existing && splitChecklistNote(shared.base, other.base) !== null,
          );
          if (ambiguousOwn || ambiguousEarlier) continue;
          const prevNotes = existing.notes;
          existing.base = shared.base;
          existing.notes = [];
          addNote(existing, shared.noteA);
          for (const prev of prevNotes) addNote(existing, prev);
          addNote(existing, shared.noteB);
          existing.ticked = existing.ticked || item.ticked;
          found = existing;
          break;
        }
      }
      if (found) {
        claimed.add(found);
        matched.set(item.index, found);
      }
    }

    const addedChecks: ChecklistEntry[] = [];
    const addedPlain: string[] = [];
    gap();
    for (const [index, line] of own.entries()) {
      if (ownRefIndices.has(index)) continue;
      const key = line.trimEnd();
      if (key === "") {
        gap();
        continue;
      }
      const check = checkByIndex.get(index);
      if (check) {
        if (!matched.has(index)) {
          const entry: ChecklistEntry = {
            kind: "check",
            prefix: check.prefix,
            afterBox: check.afterBox,
            ticked: check.ticked,
            base: check.text,
            notes: [],
          };
          entries.push(entry);
          addedChecks.push(entry);
        }
        continue;
      }
      if (!earlierPlain.has(key)) entries.push({ kind: "plain", raw: line });
      addedPlain.push(key);
    }
    for (const key of addedPlain) earlierPlain.add(key);
    for (const entry of addedChecks) earlierChecks.push(entry);
  }

  const last = entries.at(-1);
  if (last?.kind === "plain" && last.raw === "") entries.pop();
  const body = entries
    .map((entry) => (entry.kind === "plain" ? entry.raw : formatChecklist(entry)))
    .join("\n");
  return { references: references.join("\n"), body };
}

/** Characters as the hosts count them: by code point. */
const length = (text: string) => Array.from(text).length;
const SEPARATOR = "\n\n";

/**
 * A batch of several's description as the host can hold it (docs/forge.md,
 * "Batches of your own"): each change's issue references first, then the
 * changes listed in order, then the rest of the words their own pull
 * requests carry around their stories (`batchProjectText`), then each one's
 * story under its title. When all stories fit without those words, they are
 * dropped (keeping issue references when they still fit) so no story moves
 * to a comment. When the stories themselves pass the host's description
 * limit, the description keeps the list, any project text that still fits
 * with the continuation notice, and the stories that fit, in order; the rest
 * follow in order in comments, each within the host's comment limit. A story
 * too long for a comment of its own is left out whole, never cut (`tooLong`).
 */
export function batchDescription(
  entries: readonly BatchEntry[],
  limits: BatchLimits,
  /** The title of a held batch's fix its early run carries last, not approved yet (`repairSet.fixes[].trial`). */
  fix?: string,
  /**
   * The sentences after the list: the outside pull requests the batch carries
   * (`BATCH_DESCRIPTION_WORDS.outside`) and the generated files it kept (`generatedKept`).
   */
  notes: readonly string[] = [],
): BatchDescription {
  const plain = [
    BATCH_DESCRIPTION_WORDS.opening(entries.length),
    batchList(entries),
    ...notes,
    ...(fix === undefined ? [] : [BATCH_DESCRIPTION_WORDS.trial(fix)]),
  ];
  const { references, body: projectBody } = batchProjectText(
    entries.map((entry) => entry.projectText),
  );
  const withRefs = references ? [references, ...plain] : plain;
  const carrying = projectBody ? [...withRefs, projectBody] : withRefs;
  const stories = entries.flatMap((entry, index) =>
    entry.region === undefined
      ? []
      : [{ index, text: `# ${presentationMarkdownText(entry.title)}${SEPARATOR}${entry.region}` }],
  );
  const fits = (parts: readonly string[]) => length(parts.join(SEPARATOR)) <= limits.description;
  const texts = stories.map((story) => story.text);
  if (fits([...carrying, ...texts]))
    return {
      body: [...carrying, ...texts].join(SEPARATOR),
      comments: [],
      unplaced: [],
      tooLong: [],
    };

  // When every story fits without the changes' own words, drop the body text (keeping issue
  // references when they still fit) so no batch that fits today moves a story to a comment.
  if (fits([...withRefs, ...texts]))
    return {
      body: [...withRefs, ...texts].join(SEPARATOR),
      comments: [],
      unplaced: [],
      tooLong: [],
    };
  if (fits([...plain, ...texts]))
    return { body: [...plain, ...texts].join(SEPARATOR), comments: [], unplaced: [], tooLong: [] };

  // Stories overflow to comments even without the changes' own words. Keep those words in the
  // head only while it still fits with the sentence saying every story follows below.
  const continued = BATCH_DESCRIPTION_WORDS.continued(stories.length);
  const head = fits([...carrying, continued])
    ? carrying
    : fits([...withRefs, continued])
      ? withRefs
      : plain;

  // The description keeps the stories that fit in order, at least one story fewer than all,
  // with room for the sentence saying how many follow, sized as if every remaining one does.
  const before = length(head.join(SEPARATOR)) + length(SEPARATOR);
  let shown = 0;
  let kept = 0;
  while (shown < stories.length - 1) {
    const adding = length(SEPARATOR) + length((stories[shown] as (typeof stories)[number]).text);
    const following = BATCH_DESCRIPTION_WORDS.continued(stories.length - shown - 1);
    if (before + length(following) + kept + adding > limits.description) break;
    kept += adding;
    shown += 1;
  }
  const rest = stories.slice(shown);

  // Each comment opens with the marker and the part it is; sized at the most parts there can be.
  const opening = length(
    [BATCH_STORIES_MARKER, BATCH_DESCRIPTION_WORDS.part(rest.length, rest.length)].join(SEPARATOR),
  );
  const parts: { texts: string[]; size: number }[] = [];
  const unplaced: number[] = [];
  const tooLong: number[] = [];
  for (const story of rest) {
    const own = length(SEPARATOR) + length(story.text);
    if (limits.comment === 0) {
      (before + length(story.text) > limits.description ? tooLong : unplaced).push(story.index);
      continue;
    }
    if (opening + own > limits.comment) {
      tooLong.push(story.index);
      continue;
    }
    const last = parts.at(-1);
    if (last && last.size + own <= limits.comment) {
      last.texts.push(story.text);
      last.size += own;
    } else parts.push({ texts: [story.text], size: opening + own });
  }
  const following = rest.length - unplaced.length - tooLong.length;
  return {
    body: [
      ...head,
      ...(following ? [BATCH_DESCRIPTION_WORDS.continued(following)] : []),
      ...stories.slice(0, shown).map((story) => story.text),
    ].join(SEPARATOR),
    comments: parts.map((part, index) =>
      [
        BATCH_STORIES_MARKER,
        BATCH_DESCRIPTION_WORDS.part(index + 1, parts.length),
        ...part.texts,
      ].join(SEPARATOR),
    ),
    unplaced,
    tooLong,
  };
}

/**
 * A batch of one's description, as its change's own pull request reads: the
 * words around its story, the batch's notes, then the story. A story the
 * host's description limit cannot hold there is left out whole, never cut,
 * and `tooLong` says so; the words around it stay, since a story keeps at
 * most 12,000 characters of them (`changePresentationDraftSchema`'s
 * `projectText`), which every host's limit holds.
 */
export function batchOfOneDescription(
  story: { region: string; projectText: string } | undefined,
  notes: readonly string[],
  limit: number,
): { body: string; tooLong: boolean } {
  const around = [story?.projectText, ...notes];
  const whole = [...around, story?.region].filter(Boolean).join(SEPARATOR);
  if (!story || length(whole) <= limit) return { body: whole, tooLong: false };
  return { body: around.filter(Boolean).join(SEPARATOR), tooLong: true };
}
