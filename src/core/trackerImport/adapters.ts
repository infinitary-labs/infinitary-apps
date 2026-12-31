import {
  BranchUnreadable,
  type IncompleteReason,
  type IssuePage,
  SelectionUnreadable,
  type SourceIssue,
  type TrackerReader,
} from "./model";

/**
 * The three trackers' readers (docs/tracker-import.md, "Readers"). Each is
 * built over a call that can only read: `GetCall` makes a GET and nothing
 * else, and `GraphqlRead` takes a query string that must start with `query`,
 * so no reader has a way to change the tracker. The caller supplies the
 * calls through the connection the captain already granted
 * (`IntegrationsService`), so no reader brings a sign-in or reads more than
 * that connection grants.
 *
 * A reader fails closed: an answer that is not the shape the service
 * documents, or an issue with no stable id, is a gap in the branch (`unread`
 * on the page, or a thrown `BranchUnreadable`), never an empty list read as
 * complete. Readable issues on a partly unreadable page are kept.
 */

export type HttpAnswer = {
  status: number;
  body: unknown;
  /** The path of the next page when the service sent one (a `Link: rel="next"` header). */
  next?: string | undefined;
};
export type GetCall = (path: string) => Promise<HttpAnswer>;
export type GraphqlAnswer = {
  data?: unknown;
  errors?: Array<{ message?: string; extensions?: { code?: string; type?: string } }>;
};
export type GraphqlRead = (
  query: string,
  variables: Record<string, unknown>,
) => Promise<GraphqlAnswer>;

type Unread = { reason: IncompleteReason; detail: string };

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/** The list a documented answer must hold; anything else is malformed, never empty. */
function listOf(value: unknown, what: string): unknown[] {
  // i18n-exempt: reason served to the agent that shows the preview
  if (!Array.isArray(value)) throw new BranchUnreadable("unreadable", `${what} was not a list`);
  return value;
}

/** A refused status becomes the branch's reason; a good one returns the body. */
function ok(answer: HttpAnswer, what: string): unknown {
  if (answer.status >= 200 && answer.status < 300) return answer.body;
  if (answer.status === 401 || answer.status === 403 || answer.status === 404)
    // i18n-exempt: reason served to the agent that shows the preview
    throw new BranchUnreadable("access-denied", `${what} answered ${answer.status}`);
  // i18n-exempt: reason served to the agent that shows the preview
  throw new BranchUnreadable("unreadable", `${what} answered ${answer.status}`);
}

/** The same refusal for the selection itself, which has no branch to mark incomplete. */
function selectionOk(answer: HttpAnswer, what: string, hint = ""): unknown {
  try {
    return ok(answer, what);
  } catch (error) {
    throw new SelectionUnreadable(`${(error as Error).message}${hint}`);
  }
}

/** Collects readable issues and the first reason one could not be read. */
function collect(
  items: readonly unknown[],
  convert: (item: unknown) => SourceIssue | Unread | undefined,
): { issues: SourceIssue[]; unread?: Unread } {
  const issues: SourceIssue[] = [];
  let unread: Unread | undefined;
  for (const item of items) {
    const got = convert(item);
    if (!got) continue;
    if ("reason" in got) unread ??= got;
    else issues.push(got);
  }
  return { issues, ...(unread ? { unread } : {}) };
}

// ---------------------------------------------------------------- Linear

export type LinearSelection =
  | { kind: "project"; id: string }
  | { kind: "cycle"; id: string }
  | { kind: "milestone"; id: string };

// i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
const LINEAR_ISSUE = "id identifier title url state { type }";
const LINEAR_DONE = new Set(["completed", "canceled"]);
// Relation types that carry no wait; any other type than `blocks` is reported, never guessed.
const LINEAR_PLAIN = new Set(["related", "similar", "duplicate"]);

function linearIssue(node: unknown): SourceIssue | Unread {
  const n = obj(node);
  const id = text(n.id);
  // i18n-exempt: reason served to the agent that shows the preview
  if (!id) return { reason: "unreadable", detail: "a Linear issue had no stable id" };
  return {
    id,
    key: text(n.identifier) || id,
    title: text(n.title),
    url: text(n.url) || undefined,
    done: LINEAR_DONE.has(text(obj(n.state).type)),
  };
}

function graphqlData(answer: GraphqlAnswer, selection: boolean): Record<string, unknown> {
  const first = answer.errors?.[0];
  if (first) {
    const code = `${first.extensions?.code ?? ""}${first.extensions?.type ?? ""}`.toLowerCase();
    const denied =
      code.includes("forbidden") ||
      code.includes("authentication") ||
      code.includes("authorization");
    // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
    const message = first.message ?? "Linear refused the read";
    if (selection) throw new SelectionUnreadable(message);
    throw new BranchUnreadable(denied ? "access-denied" : "unreadable", message);
  }
  return obj(answer.data);
}

/** The next cursor of a Linear connection; a non-final page with no cursor is malformed. */
function linearNext(pageInfo: unknown): string | undefined {
  const info = obj(pageInfo);
  if (typeof info.hasNextPage !== "boolean")
    // i18n-exempt: reason served to the agent that shows the preview
    throw new BranchUnreadable("unreadable", "a Linear page had no pageInfo");
  if (!info.hasNextPage) return undefined;
  const cursor = text(info.endCursor);
  // i18n-exempt: reason served to the agent that shows the preview
  if (!cursor)
    throw new BranchUnreadable("unreadable", "a Linear page said more follow but gave no cursor");
  return cursor;
}

export function linearReader(
  read: GraphqlRead,
  selection: LinearSelection,
  workspace: string,
): TrackerReader {
  const edge = { project: "project", cycle: "cycle", milestone: "projectMilestone" }[
    selection.kind
  ];
  return {
    tracker: "linear",
    instance: workspace,
    async select(cursor) {
      const query = `query($id: String!, $after: String) { ${edge}(id: $id) { issues(first: 100, after: $after) { nodes { ${LINEAR_ISSUE} } pageInfo { hasNextPage endCursor } } } }`;
      const data = graphqlData(
        await read(query, { id: selection.id, after: cursor ?? null }),
        true,
      );
      if (!data[edge])
        throw new SelectionUnreadable(
          // i18n-exempt: reason served to the agent that shows the preview
          `Linear ${selection.kind} ${selection.id} was not found or not readable`,
        );
      try {
        const issues = obj(obj(data[edge]).issues);
        // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
        const got = collect(listOf(issues.nodes, "Linear issues"), linearIssue);
        // A selection's issue with no stable id cannot be filed or found again: refuse it whole.
        if (got.unread) throw new BranchUnreadable(got.unread.reason, got.unread.detail);
        return { issues: got.issues, next: linearNext(issues.pageInfo) };
      } catch (error) {
        throw error instanceof BranchUnreadable ? new SelectionUnreadable(error.message) : error;
      }
    },
    async blockedBy(id, cursor): Promise<IssuePage> {
      const query = `query($id: String!, $after: String) { issue(id: $id) { updatedAt inverseRelations(first: 100, after: $after) { nodes { type issue { ${LINEAR_ISSUE} } } pageInfo { hasNextPage endCursor } } } }`;
      const answer = await read(query, { id, after: cursor ?? null });
      let refused: Unread | undefined;
      let data: Record<string, unknown>;
      try {
        data = graphqlData(answer, false);
      } catch (error) {
        // Errors beside readable data: keep the blockers read, and mark the branch unread.
        if (!(error instanceof BranchUnreadable) || !obj(answer.data).issue) throw error;
        refused = { reason: error.reason, detail: error.message };
        data = obj(answer.data);
      }
      const issue = obj(data.issue);
      if (!data.issue)
        // i18n-exempt: reason served to the agent that shows the preview
        throw new BranchUnreadable("access-denied", `Linear issue ${id} is not readable`);
      const relations = obj(issue.inverseRelations);
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      const nodes = listOf(relations.nodes, "Linear relations");
      let unread: Unread | undefined;
      const blockers = collect(nodes, (raw) => {
        const relation = obj(raw);
        const type = text(relation.type);
        if (type === "blocks") return linearIssue(relation.issue);
        if (LINEAR_PLAIN.has(type)) return undefined;
        // i18n-exempt: reason served to the agent that shows the preview
        unread ??= {
          reason: "unsupported-link",
          detail: `Linear relation type ${type || "unknown"}`,
        };
        return undefined;
      });
      let next: string | undefined;
      try {
        next = linearNext(relations.pageInfo);
      } catch (error) {
        // A page that cannot say what follows still gave its blockers: keep them, mark the rest unread.
        if (!(error instanceof BranchUnreadable)) throw error;
        refused ??= { reason: error.reason, detail: error.message };
      }
      const gap = refused ?? blockers.unread ?? unread;
      return {
        issues: blockers.issues,
        ...(next !== undefined ? { next } : {}),
        revision: text(issue.updatedAt),
        ...(gap ? { unread: gap } : {}),
      };
    },
  };
}

// ------------------------------------------------------------------ Jira

export type JiraSelection =
  | { kind: "jql"; jql: string }
  | { kind: "board"; id: string }
  | { kind: "sprint"; id: string };

export type JiraOptions = {
  /** The Jira site's host, such as `example.atlassian.net`: the instance its ids belong to. */
  site: string;
  /**
   * Link types that mean a wait, by link type id, and the side of the link
   * that is the blocker: `inward` when the type's inward description reads
   * "is blocked by". Atlassian's built-in "Blocks" type is read as `inward`.
   */
  blocking?: Record<string, "inward" | "outward">;
  /** Link type ids that carry no wait. The built-in Relates, Duplicate and Cloners are ignored. */
  ignore?: readonly string[];
};

const JIRA_FIELDS = "summary,status";
// i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
const JIRA_BUILT_IN_IGNORED = new Set(["Relates", "Duplicate", "Cloners"]);

function jiraIssue(raw: unknown, site: string): SourceIssue | Unread {
  const n = obj(raw);
  const id = text(n.id);
  const key = text(n.key);
  // i18n-exempt: reason served to the agent that shows the preview
  if (!id || !key) return { reason: "unreadable", detail: "a Jira issue had no stable id or key" };
  const fields = obj(n.fields);
  return {
    id,
    key,
    title: text(fields.summary),
    url: `https://${site}/browse/${key}`,
    done: text(obj(obj(fields.status).statusCategory).key) === "done",
  };
}

export function jiraReader(
  get: GetCall,
  selection: JiraSelection,
  options: JiraOptions,
): TrackerReader {
  const site = options.site;
  let linkTypes: Promise<Map<string, "inward" | "outward" | "ignore">> | undefined;
  /** Each link type by id, as the site configured it, defaulted by Atlassian's built-in names. */
  const types = (): Promise<Map<string, "inward" | "outward" | "ignore">> => {
    linkTypes ??= (async () => {
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      const body = obj(ok(await get("/rest/api/3/issueLinkType"), "Jira link types"));
      const map = new Map<string, "inward" | "outward" | "ignore">();
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      for (const raw of listOf(body.issueLinkTypes, "Jira link types")) {
        const t = obj(raw);
        const id = text(t.id);
        if (t.name === "Blocks") map.set(id, "inward");
        else if (JIRA_BUILT_IN_IGNORED.has(text(t.name))) map.set(id, "ignore");
      }
      for (const [id, side] of Object.entries(options.blocking ?? {})) map.set(id, side);
      for (const id of options.ignore ?? []) map.set(id, "ignore");
      return map;
    })();
    return linkTypes;
  };
  return {
    tracker: "jira",
    instance: site,
    async select(cursor) {
      let path: string;
      if (selection.kind === "jql")
        path = `/rest/api/3/search/jql?jql=${encodeURIComponent(selection.jql)}&fields=${JIRA_FIELDS}&maxResults=100`;
      else
        path = `/rest/software/1.0/${selection.kind}/${encodeURIComponent(selection.id)}/issue?fields=${JIRA_FIELDS}&maxResults=100`;
      if (cursor) path += `&nextPageToken=${encodeURIComponent(cursor)}`;
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      const body = obj(selectionOk(await get(path), `Jira ${selection.kind}`));
      if (!Array.isArray(body.issues))
        // i18n-exempt: reason served to the agent that shows the preview
        throw new SelectionUnreadable("Jira's answer held no list of issues");
      const next = text(body.nextPageToken) || undefined;
      // A page that is not the last must carry the token that reaches the rest.
      if (!next && body.isLast === false)
        // i18n-exempt: reason served to the agent that shows the preview
        throw new SelectionUnreadable("Jira said more issues follow but gave no page token");
      const got = collect(body.issues, (raw) => jiraIssue(raw, site));
      if (got.unread) throw new SelectionUnreadable(got.unread.detail);
      return { issues: got.issues, next };
    },
    async blockedBy(id) {
      const classified = await types();
      const path = `/rest/api/3/issue/${encodeURIComponent(id)}?fields=issuelinks,updated,${JIRA_FIELDS}`;
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      const body = obj(ok(await get(path), `Jira issue ${id}`));
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      const links = listOf(obj(body.fields).issuelinks, "Jira issue links");
      let unread: Unread | undefined;
      const blockers = collect(links, (raw) => {
        const link = obj(raw);
        const typeId = text(obj(link.type).id);
        const how = classified.get(typeId);
        if (how === "ignore") return undefined;
        if (how === undefined) {
          // i18n-exempt: reason served to the agent that shows the preview
          unread ??= {
            reason: "unsupported-link",
            detail: `Jira link type ${typeId || "unknown"} is not classified as blocking or not`,
          };
          return undefined;
        }
        // The link lists the other issue on the side whose description names this issue's role.
        const blocker = how === "inward" ? link.inwardIssue : link.outwardIssue;
        if (!blocker && !link.inwardIssue && !link.outwardIssue)
          // i18n-exempt: reason served to the agent that shows the preview
          return { reason: "unreadable", detail: "a Jira link named no issue on either side" };
        return blocker ? jiraIssue(blocker, site) : undefined;
      });
      return {
        issues: blockers.issues,
        revision: text(obj(body.fields).updated),
        ...((blockers.unread ?? unread) ? { unread: (blockers.unread ?? unread) as Unread } : {}),
      };
    },
  };
}

// ------------------------------------------------------ GitHub Projects

export type GithubSelection = {
  owner: string;
  ownerKind: "orgs" | "users";
  project: number;
  /** A saved view of the project: only the items its filter shows are imported. */
  view?: number;
};

type Place = { owner: string; repo: string; number: number };
const ISSUE_URL = /(?:repos\/|github\.com\/)([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)/;

function githubPlace(raw: Record<string, unknown>): Place | undefined {
  const match = ISSUE_URL.exec(text(raw.url) || text(raw.html_url) || text(raw.issue_url));
  return match
    ? { owner: match[1] as string, repo: match[2] as string, number: Number(match[3]) }
    : undefined;
}

/**
 * GitHub Projects reads items from the Projects REST endpoints (a saved
 * view's own items when one is chosen) and each issue's blockers from the
 * Issues dependencies endpoint. `read:project` is not requested by the app's
 * sign-in, so a private project's read is refused and the preview says to opt
 * in to Projects access.
 */
export function githubProjectsReader(
  get: GetCall,
  selection: GithubSelection,
  host = "github.com",
): TrackerReader {
  const places = new Map<string, Place>();
  const issue = (raw: Record<string, unknown>): SourceIssue | Unread => {
    const place = githubPlace(raw);
    const id = text(raw.id);
    // i18n-exempt: reason served to the agent that shows the preview
    if (!place || !id)
      return { reason: "unreadable", detail: "a GitHub issue had no stable id or repository" };
    places.set(id, place);
    return {
      id,
      key: `${place.owner}/${place.repo}#${place.number}`,
      title: text(raw.title),
      url: text(raw.html_url) || undefined,
      done: text(raw.state) === "closed",
    };
  };
  return {
    tracker: "github-projects",
    instance: host,
    async select(cursor) {
      const base = `/${selection.ownerKind}/${selection.owner}/projectsV2/${selection.project}`;
      const path =
        cursor ??
        `${base}${selection.view !== undefined ? `/views/${selection.view}` : ""}/items?per_page=100`;
      const answer = await get(path);
      const hint =
        answer.status === 403 || answer.status === 404
          ? // i18n-exempt: reason served to the agent that shows the preview
            ". A private project needs the opt-in to read Projects data."
          : "";
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      const items = selectionOk(answer, "GitHub project items", hint);
      if (!Array.isArray(items))
        // i18n-exempt: reason served to the agent that shows the preview
        throw new SelectionUnreadable("GitHub's project items were not a list");
      const issues: SourceIssue[] = [];
      for (const item of items) {
        const entry = obj(item);
        const kind = text(entry.content_type ?? entry.type);
        // Drafts and pull requests carry no issue to file; any other kind is not guessed at.
        if (kind === "DraftIssue" || kind === "PullRequest") continue;
        // i18n-exempt: reason served to the agent that shows the preview
        if (kind !== "Issue")
          throw new SelectionUnreadable(`GitHub project item of type ${kind || "unknown"}`);
        // An Issue item with no readable content is unread, never a draft.
        if (!entry.content)
          // i18n-exempt: reason served to the agent that shows the preview
          throw new SelectionUnreadable("a GitHub project issue item had no readable content");
        const got = issue(obj(entry.content));
        if ("reason" in got) throw new SelectionUnreadable(got.detail);
        issues.push(got);
      }
      return { issues, next: answer.next };
    },
    async blockedBy(id, cursor) {
      const place = places.get(id);
      if (!place)
        // i18n-exempt: reason served to the agent that shows the preview
        throw new BranchUnreadable("unreadable", `GitHub issue ${id} has no known repository`);
      const path =
        cursor ??
        `/repos/${place.owner}/${place.repo}/issues/${place.number}/dependencies/blocked_by?per_page=100`;
      const answer = await get(path);
      // i18n-exempt: tracker query, built-in link type names and reason served to the agent that shows the preview
      const items = listOf(ok(answer, `GitHub issue ${id}`), "GitHub blockers");
      const got = collect(items, (raw) => {
        const r = obj(raw);
        // The dependency answer names the repository by url or `repository_url`.
        return issue(
          githubPlace(r) ? r : { ...r, url: `${text(r.repository_url)}/issues/${text(r.number)}` },
        );
      });
      return {
        issues: got.issues,
        next: answer.next,
        ...(got.unread ? { unread: got.unread } : {}),
      };
    },
  };
}
