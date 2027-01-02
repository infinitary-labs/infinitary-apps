import { randomBytes } from "node:crypto";
import { fenced } from "@shared/outsideData";
import { z } from "zod";
import { ForgeAllowanceSpent, ForgeMovedError, isEmptyCommentedShell } from "../../forge";
import type { IntegrationEventItem, IntegrationEventSpec, IntegrationLook } from "../binding";
import {
  every,
  type GithubLookRead,
  instant,
  type MovedRepositories,
  movedTo,
  REPOSITORY,
} from "./githubRuns";

/**
 * GitHub's comment event (docs/integrations.md, "GitHub's events"): a
 * comment on a thread the signed-in person takes part in, read on the
 * app's tick through that sign-in. A pull request's question can arrive as
 * a conversation comment, a review's own words or a comment on a line, so
 * one updated thread is read at all three. Each item is one comment by its
 * id. What to do about it is the rule's own words.
 */

export const COMMENT_RECEIVED = "comment_received";

// i18n-exempt: the agents' names for the filters; Settings shows the catalog's words
const FILTERS = [
  {
    name: "repository",
    label: "Repository (owner/name or blank for all; only threads you take part in)",
  },
] as const;

export const GITHUB_COMMENT_EVENTS: readonly IntegrationEventSpec[] = [
  {
    name: COMMENT_RECEIVED,
    // i18n-exempt: the agents' name for the event; Settings shows the catalog's words
    label: "A comment arrives",
    // i18n-exempt: the agents' description of the event; Settings shows the catalog's words
    description:
      "A comment arrives on an issue or pull request the signed-in person takes part in: told once per comment. Leave repository empty for every such thread, or name one as owner/name. Comments by that sign-in are left out. A pull request is read at its conversation, its review summaries and its line comments, and waits for the review to be submitted before telling its line comments. An empty COMMENTED review is left out. The summary carries the repository, whether it is an issue or a pull request, its number, title, author, time, page and a short excerpt. Only a comment after the rule starts listening is told.",
    every: 1,
    filters: FILTERS,
    checkFilter: (filter) => {
      const repository = filter?.repository?.trim() ?? "";
      if (repository && !REPOSITORY.test(repository))
        // i18n-exempt: a refusal served to the agent saving the rule, which reads English
        return "Name the repository as owner/name, or leave it empty to listen to every thread you take part in.";
      return undefined;
    },
  },
];

type Notification = {
  updated_at?: string;
  repository?: { full_name?: string };
  subject?: {
    title?: string;
    url?: string | null;
    type?: string;
  };
};

type CommentRow = {
  id?: number;
  user?: { login?: string } | null;
  body?: string | null;
  html_url?: string;
  created_at?: string;
  submitted_at?: string;
  pull_request_review_id?: number | null;
  state?: string;
};

const timestamp = z.number().int().nonnegative();
const placeSchema = z.object({
  started: timestamp,
  newest: timestamp,
  seen: z.record(z.string(), timestamp),
  missed: z.record(
    z.string(),
    z.object({
      since: timestamp,
      tries: z.number().int().positive(),
      notice: z.object({
        repository: z.string().regex(REPOSITORY),
        thread: z.object({ kind: z.enum(["issue", "pull"]), number: timestamp }),
        updated: timestamp,
        title: z.string(),
      }),
    }),
  ),
  pollAfter: timestamp.optional(),
});
type Place = z.infer<typeof placeSchema>;
type Thread = { kind: "issue" | "pull"; number: number };
type Notice = { repository: string; thread: Thread; updated: number; title: string };

// Reuse the late-notification window Slack uses.
const LOOK_BACK = 10 * 60_000;
const MAX_MISSED_TRIES = 10;
// Match watchGate's margin so a 1-minute tick arriving slightly before X-Poll-Interval does not skip a minute.
const POLL_EARLY_MS = 1000;
const EXCERPT = 180;
const FENCE = "github-comment";

function placeOf(cursor: string | null, now: number): IntegrationLook | Place {
  const started = Math.ceil(now / 1000) * 1000;
  const empty: Place = { started, newest: started, seen: {}, missed: {} };
  if (cursor === null) return { cursor: JSON.stringify(empty), items: [] };
  try {
    const raw: unknown = JSON.parse(cursor);
    const parsed = placeSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  } catch {
    // A lost cursor must not replay comments from before the rule was armed.
  }
  return { cursor: JSON.stringify(empty), items: [], resynced: true };
}

const floorOf = (place: Place) => Math.max(place.started, place.newest - LOOK_BACK);

function threadOf(subject: Notification["subject"]): Thread | undefined {
  const url = subject?.url?.split("?")[0] ?? "";
  const match = url.match(/\/(?:issues|pulls)\/(\d+)$/);
  if (!match || !subject) return undefined;
  const number = Number(match[1]);
  if (!Number.isInteger(number)) return undefined;
  const pull = subject.type === "PullRequest" || /\/pulls\/\d+$/.test(url);
  if (subject.type !== "Issue" && subject.type !== "PullRequest" && !pull) return undefined;
  return { kind: pull ? "pull" : "issue", number };
}

function excerpt(body: string | null | undefined): string {
  const line = (body ?? "").replace(/\s+/g, " ").trim();
  return line.length <= EXCERPT ? line : `${line.slice(0, EXCERPT - 1)}…`;
}

function outside(words: string, at: number): string {
  return fenced(words, { label: FENCE, value: randomBytes(8).toString("hex"), at });
}

function itemOf(
  kind: "comment" | "review" | "line",
  row: CommentRow,
  repository: string,
  thread: Thread,
  title: string,
  at: string,
  now: number,
): IntegrationEventItem | undefined {
  if (typeof row.id !== "number") return undefined;
  // i18n-exempt: the event's summary, read by the first mate in English
  const where = thread.kind === "pull" ? "pull request" : "issue";
  const page =
    row.html_url ??
    `https://github.com/${repository}/${thread.kind === "pull" ? "pull" : "issues"}/${thread.number}`;
  const who = row.user?.login || "someone";
  // i18n-exempt: the event's summary, read by the first mate in English
  return {
    id: `${kind}:${row.id}`,
    summary: [
      `${kind} ${row.id} by ${who} on ${where} ${repository}#${thread.number} at ${at} ${page}`,
      `title ${outside(title, now)}`,
      `excerpt ${outside(excerpt(row.body), now)}`,
    ].join(" "),
  };
}

async function listed(read: GithubLookRead, path: string): Promise<CommentRow[]> {
  return every(read, path, (body) => (Array.isArray(body) ? (body as CommentRow[]) : undefined));
}

async function notifications(
  read: GithubLookRead,
  repository: string | undefined,
  since: string,
  moved: MovedRepositories,
  polled: (seconds: number | undefined) => void,
): Promise<Notification[]> {
  const query = new URLSearchParams({
    participating: "true",
    all: "true",
    since,
    per_page: "50",
  });
  const pathFor = (name: string | undefined) =>
    `${name ? `/repos/${name}` : ""}/notifications?${query}`;
  const readAt = (name: string | undefined) =>
    every(
      read,
      pathFor(name),
      (body) => (Array.isArray(body) ? (body as Notification[]) : undefined),
      (page) => polled(page.pollIntervalSeconds),
    );
  if (!repository) return readAt(undefined);
  const current = moved.get(repository.toLowerCase()) ?? repository;
  try {
    return await readAt(current);
  } catch (error) {
    const next = error instanceof ForgeMovedError ? await movedTo(read, error.path) : undefined;
    if (!next || next.toLowerCase() === current.toLowerCase()) throw error;
    moved.set(repository.toLowerCase(), next);
    return readAt(next);
  }
}

function noticesOf(rows: Notification[], floor: number): Map<string, Notice> {
  const notices = new Map<string, Notice>();
  for (const row of rows) {
    const updated = Date.parse(row.updated_at ?? "");
    const repository = row.repository?.full_name;
    const thread = threadOf(row.subject);
    if (
      !Number.isFinite(updated) ||
      updated < floor ||
      !repository ||
      !REPOSITORY.test(repository) ||
      !thread
    )
      continue;
    const key = `${repository.toLowerCase()}#${thread.number}`;
    if ((notices.get(key)?.updated ?? -1) >= updated) continue;
    notices.set(key, { repository, thread, updated, title: row.subject?.title ?? "" });
  }
  return notices;
}

async function readThread(read: GithubLookRead, notice: Notice, since: number) {
  const { repository, thread } = notice;
  const root = `/repos/${repository}`;
  const comments = await listed(
    read,
    `${root}/issues/${thread.number}/comments?since=${encodeURIComponent(instant(since))}&per_page=100`,
  );
  const conversation = comments.map((row) => ({
    kind: "comment" as const,
    row,
    time: row.created_at,
  }));
  if (thread.kind === "issue") return conversation;

  const pull = `${root}/pulls/${thread.number}`;
  // The line list filters on the line's update time, not the enclosing review's submission time.
  // A newly visible line can therefore be older than the earliest time we're listening for.
  const lines = await listed(read, `${pull}/comments?per_page=100`);
  const reviews = await listed(read, `${pull}/reviews?per_page=100`);
  const submitted = new Map(
    reviews.filter((row) => row.state !== "PENDING").map((row) => [row.id, row.submitted_at]),
  );
  return [
    ...conversation,
    ...lines.map((row) => ({
      kind: "line" as const,
      row,
      time:
        row.pull_request_review_id == null
          ? row.created_at
          : submitted.get(row.pull_request_review_id),
    })),
    ...reviews
      .filter((row) => row.state !== "PENDING" && !isEmptyCommentedShell(row))
      .map((row) => ({
        kind: "review" as const,
        row,
        time: row.submitted_at,
      })),
  ];
}

export async function lookForComments(
  read: GithubLookRead,
  cursor: string | null,
  filter: Record<string, string> | undefined,
  now: number,
  viewer: string,
  moved: MovedRepositories = new Map(),
): Promise<IntegrationLook> {
  const named = filter?.repository?.trim() ?? "";
  if (named && !REPOSITORY.test(named)) {
    // i18n-exempt: a refusal served to the agent saving the rule, which reads English
    throw new Error(
      "Name the repository as owner/name, or leave it empty to listen to every thread you take part in.",
    );
  }
  if (!viewer) {
    // i18n-exempt: the scheduler reports this as a failed integration read
    throw new Error("GitHub has not confirmed who is signed in.");
  }
  const place = placeOf(cursor, now);
  if ("cursor" in place) return place;
  if ((place.pollAfter ?? 0) - POLL_EARLY_MS > now)
    return { cursor: JSON.stringify(place), items: [] };
  const floor = floorOf(place);
  let interval = 0;
  const rows = await notifications(read, named || undefined, instant(floor), moved, (seconds) => {
    if (typeof seconds === "number" && Number.isFinite(seconds))
      interval = Math.max(interval, seconds);
  });
  const notices = noticesOf(rows, floor);
  const items: IntegrationEventItem[] = [];
  const next: Place = {
    ...place,
    pollAfter: interval ? now + Math.ceil(interval * 1000) : undefined,
  };
  for (const [key, miss] of Object.entries(place.missed)) {
    if (miss.tries >= MAX_MISSED_TRIES || notices.has(key)) continue;
    notices.set(key, miss.notice);
  }
  for (const [key, notice] of notices) {
    const miss = place.missed[key];
    if (miss && miss.tries >= MAX_MISSED_TRIES && notice.updated <= miss.notice.updated) continue;
    const pending = miss && miss.tries < MAX_MISSED_TRIES ? miss : undefined;
    const since = pending?.since ?? floor;
    let readRows: Awaited<ReturnType<typeof readThread>>;
    try {
      readRows = await readThread(read, notice, since);
    } catch (error) {
      if (error instanceof ForgeAllowanceSpent) throw error;
      next.missed[key] = {
        since,
        tries: (pending?.tries ?? 0) + 1,
        notice,
      };
      continue;
    }
    delete next.missed[key];
    for (const { kind, row, time } of readRows) {
      const at = Date.parse(time ?? "");
      if (!Number.isFinite(at) || at < since || typeof row.id !== "number") continue;
      const id = `${kind}:${row.id}`;
      if (Object.hasOwn(next.seen, id)) continue;
      next.seen[id] = at;
      next.newest = Math.max(next.newest, at);
      if (row.user?.login?.toLowerCase() === viewer.toLowerCase()) continue;
      const item = itemOf(
        kind,
        row,
        notice.repository,
        notice.thread,
        notice.title,
        instant(at),
        now,
      );
      if (item) items.push(item);
    }
  }
  const nextFloor = floorOf(next);
  let keepSeenFrom = nextFloor;
  for (const [key, miss] of Object.entries(next.missed)) {
    if (miss.tries < MAX_MISSED_TRIES) keepSeenFrom = Math.min(keepSeenFrom, miss.since);
    else if (miss.notice.updated < nextFloor) delete next.missed[key];
  }
  next.seen = Object.fromEntries(Object.entries(next.seen).filter(([, at]) => at >= keepSeenFrom));
  return { cursor: JSON.stringify(next), items };
}
