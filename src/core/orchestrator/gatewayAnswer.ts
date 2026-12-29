import { cutText } from "@shared/textCut";
import { keepFields } from "../forge/answerFields";
import type { ForgeApi, ForgeApiResponse } from "../forge/api";

/**
 * What the gateway serves a task of a host's answer (`docs/forge.md`, "The
 * gateway"): its status, ids and paging, the body with credentials removed,
 * and only the fields a read names.
 */

/**
 * Query names GitHub (and the same shape on GitLab) uses for a temporary
 * credential on a link. A private file's `download_url` carries `token`.
 * Anything else in the answer, including the file's content, stays.
 */
const CREDENTIAL_QUERY = new Set(["token", "access_token"]);

/**
 * Field names GitHub uses for a credential in an answer's body. A private
 * repository's answer carries `temp_clone_token`, which clones it (INF-652).
 * An empty one, as a public repository's answer has, holds nothing and stays.
 */
const CREDENTIAL_FIELDS = new Set(["temp_clone_token"]);

// i18n-exempt: a note in the gateway answer served to the crewmate
export const DOWNLOAD_TOKEN_NOTE = "Download tokens were removed from links.";

// i18n-exempt: a note in the gateway answer served to the crewmate
export const CLONE_TOKEN_NOTE = "Temporary clone tokens were removed.";

/**
 * Status, ids and the bounded answer; a next page only as a path a read may
 * reach. A read that names `fields` gets only those of a successful answer's
 * body; a refusal's body is the host's own words, kept whole so the caller
 * learns why. A picked answer is written without indentation, which is
 * about a quarter of a long list of short facts.
 */
export function render(
  response: ForgeApiResponse,
  api: ForgeApi,
  said: string[] = [],
  fields?: readonly string[],
): string {
  return rendered(response, api, said, fields).text;
}

/**
 * `render`'s text, and the body it serves, for a read to measure what it
 * keeps. `from` is the path the read sent, which the next page continues.
 */
export function rendered(
  response: ForgeApiResponse,
  api: ForgeApi,
  said: string[] = [],
  fields?: readonly string[],
  from?: string,
  cutAt?: number,
): { text: string; body: unknown } {
  let body: unknown = response.body;
  if (response.body) {
    try {
      body = JSON.parse(response.body);
    } catch {
      body = response.body;
    }
  } else body = null;
  const removed = { links: false, fields: false };
  let cleaned = stripCredentials(body, removed);
  let unmatched: string[] = [];
  const picked = fields !== undefined && response.status < 300;
  if (picked) {
    const kept = keepFields(cleaned, fields);
    cleaned = kept.kept ?? null;
    unmatched = kept.unmatched;
  }
  let longest = 0;
  if (cutAt !== undefined)
    cleaned = cutStrings(cleaned, cutAt, (length) => {
      longest = Math.max(longest, length);
    });
  const notes = [
    ...said,
    cutAt !== undefined && longest > cutAt
      ? // i18n-exempt: a note in the gateway answer served to the crewmate
        `A text of ${longest} characters is cut at ${cutAt}: the answer is one object, and the rest does not fit the read limit.`
      : undefined,
    // i18n-exempt: a note in the gateway answer served to the crewmate
    response.status === 404 ? "404 can also mean the sign-in cannot see the route." : undefined,
    // i18n-exempt: a note in the gateway answer served to the crewmate
    response.status === 403 && response.rateLimit?.remaining === 0
      ? "The hourly allowance is spent; retry after the reset time."
      : undefined,
    // Bitbucket answers a spent hourly allowance with a 429.
    // i18n-exempt: a note in the gateway answer served to the crewmate
    response.status === 429 ? "The hourly allowance is spent; retry later." : undefined,
    removed.links ? DOWNLOAD_TOKEN_NOTE : undefined,
    removed.fields ? CLONE_TOKEN_NOTE : undefined,
    // i18n-exempt: a note in the gateway answer served to the crewmate
    unmatched.length > 0 ? `Nothing in the answer matched ${unmatched.join(", ")}.` : undefined,
  ].filter((note) => note !== undefined);
  const text = JSON.stringify(
    {
      status: response.status,
      ok: response.status < 300,
      requestId: response.requestId,
      ...(response.rateLimit ? { rateLimit: response.rateLimit } : {}),
      ...(response.retryAfterSeconds ? { retryAfterSeconds: response.retryAfterSeconds } : {}),
      ...(response.nearLimit ? { nearLimit: true } : {}),
      ...(response.pollIntervalSeconds
        ? { pollIntervalSeconds: response.pollIntervalSeconds }
        : {}),
      nextPath: api.nextPath(response.link, from),
      ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
      body: cleaned,
    },
    null,
    picked ? undefined : 2,
  );
  return { text, body: cleaned };
}

/** The answer with every `body` text, a note's words, cut to `at` characters; `seen` hears each one's own length. */
function cutStrings(
  value: unknown,
  at: number,
  seen: (length: number) => void,
  key?: string,
): unknown {
  if (typeof value === "string") {
    if (key !== "body") return value;
    seen(value.length);
    return cutText(value, at);
  }
  if (Array.isArray(value)) return value.map((item) => cutStrings(item, at, seen, key));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, cutStrings(item, at, seen, name)]),
    );
  return value;
}

/** The ids a receipt keeps of one list. */
const RECEIPT_IDS = 100;

/**
 * What a write answered, as a receipt, when its success passed the read limit
 * (GitLab answers a resolve with the whole discussion). The write was
 * accepted, so the receipt is the known status and, when the answer was read,
 * the discussion's typed facts (its id, `resolved`, `individual_note`) and the
 * first valid note ids; never the words. With no body to read it is the status
 * alone and says no id was kept. Its size is bounded by what it keeps: short
 * facts and at most `RECEIPT_IDS` numbers.
 */
export function receiptOf(response: ForgeApiResponse | null, status: number): ForgeApiResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(response?.body ?? "");
  } catch {
    parsed = null;
  }
  const facts = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  const found = facts ? (parsed as Record<string, unknown>) : {};
  const kept: Record<string, unknown> = {};
  if (typeof found.id === "string" && found.id.length <= 200) kept.id = found.id;
  for (const flag of ["resolved", "individual_note"])
    if (typeof found[flag] === "boolean") kept[flag] = found[flag];
  const noteIds = Array.isArray(found.notes)
    ? found.notes.flatMap((note) => {
        const id = (note as { id?: unknown } | null)?.id;
        return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? [id] : [];
      })
    : [];
  const heldIds = noteIds.slice(0, RECEIPT_IDS);
  // i18n-exempt: a note in the gateway answer served to the crewmate
  const receipt = facts
    ? "The write was accepted. Its answer passed the read limit, so this keeps only the discussion's id and state and the first note ids; `noteIds` says how many of the answer's valid note ids are kept."
    : "The write was accepted. Its answer passed the read limit and could not be read, so only its status is kept and no id.";
  return {
    requestId: null,
    rateLimit: null,
    retryAfterSeconds: null,
    link: null,
    ...response,
    status,
    body: JSON.stringify({
      ...kept,
      ...(facts
        ? {
            notes: heldIds.map((id) => ({ id })),
            noteIds: { kept: heldIds.length, of: noteIds.length },
          }
        : {}),
      receipt,
    }),
  };
}

/**
 * Remove credentials from a parsed answer: credential query parameters from
 * every link, and every nonempty credential field at any depth. A value is a
 * link only when the whole string is one, so file content that mentions a
 * token is left as GitHub returned it.
 */
function stripCredentials(value: unknown, removed: { links: boolean; fields: boolean }): unknown {
  if (typeof value === "string") {
    const stripped = stripCredentialQuery(value);
    if (stripped === null) return value;
    removed.links = true;
    return stripped;
  }
  if (Array.isArray(value)) return value.map((item) => stripCredentials(item, removed));
  if (value !== null && typeof value === "object") {
    // fromEntries defines each key as its own field, so an answer's "__proto__" stays a field.
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        if (CREDENTIAL_FIELDS.has(key) && typeof item === "string" && item !== "") {
          removed.fields = true;
          return [];
        }
        return [[key, stripCredentials(item, removed)]];
      }),
    );
  }
  return value;
}

function stripCredentialQuery(text: string): string | null {
  if (!/^https?:\/\//i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const drop = [...url.searchParams.keys()].filter((key) =>
    CREDENTIAL_QUERY.has(key.toLowerCase()),
  );
  if (drop.length === 0) return null;
  for (const key of drop) url.searchParams.delete(key);
  return url.toString();
}
