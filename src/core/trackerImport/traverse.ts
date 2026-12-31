import {
  BranchUnreadable,
  type GraphNode,
  type ImportGraph,
  type IncompleteReason,
  type IssuePage,
  SelectionUnreadable,
  type SourceIssue,
  type TrackerReader,
} from "./model";

export const DEFAULT_MAX_ISSUES = 500;
export const MAX_PAGES_PER_READ = 200;

export type TraverseOptions = {
  /** Most issues recorded in all; the rest are recorded unread and marked incomplete. */
  maxIssues?: number;
};

type Gap = { reason: IncompleteReason; detail: string };

/**
 * Every page of one list, with the gap that stopped it when one did. A
 * repeated cursor, a page cap, a changed revision between pages and a page
 * the reader could not fully read each end as a gap, never as a short list
 * read as whole. A selection read throws its failure instead: with no
 * selection there is nothing to preview.
 */
async function allPages(
  fetchPage: (cursor?: string) => Promise<IssuePage>,
  selection: boolean,
): Promise<{ issues: SourceIssue[]; gap?: Gap }> {
  const issues: SourceIssue[] = [];
  const seen = new Set<string>();
  let revision: string | undefined;
  let cursor: string | undefined;
  let gap: Gap | undefined;
  for (let page = 0; page < MAX_PAGES_PER_READ; page++) {
    let got: IssuePage;
    try {
      got = await fetchPage(cursor);
    } catch (error) {
      if (selection) {
        if (error instanceof SelectionUnreadable) throw error;
        throw new SelectionUnreadable(error instanceof Error ? error.message : String(error));
      }
      if (error instanceof BranchUnreadable)
        return { issues, gap: { reason: error.reason, detail: error.message } };
      return {
        issues,
        // i18n-exempt: reason served to the agent that shows the preview
        gap: {
          reason: "unreadable",
          detail: error instanceof Error ? error.message : String(error),
        },
      };
    }
    if (page > 0 && got.revision !== revision)
      // i18n-exempt: reason served to the agent that shows the preview
      return {
        issues,
        gap: {
          reason: "changed-mid-read",
          detail: "the issue changed while its blockers were being read",
        },
      };
    revision = got.revision;
    issues.push(...got.issues);
    gap ??= got.unread;
    if (got.next === undefined) return { issues, ...(gap ? { gap } : {}) };
    if (seen.has(got.next))
      // i18n-exempt: reason served to the agent that shows the preview
      return {
        issues,
        gap: { reason: "unreadable", detail: "the tracker repeated a page cursor" },
      };
    seen.add(got.next);
    cursor = got.next;
  }
  return {
    issues,
    // i18n-exempt: reason served to the agent that shows the preview
    gap: { reason: "cap-reached", detail: `more than ${MAX_PAGES_PER_READ} pages` },
  };
}

/**
 * Reads the selection, then follows blocked-by links upstream breadth first
 * across every reachable open issue, once each however many paths reach it.
 * A finished issue is recorded but its own blockers are not read: it blocks
 * nothing, so what is upstream of it cannot hold work. The issue limit counts
 * from the first selected issue: an issue past it is recorded unread and
 * marked incomplete. An issue seen finished in one read and open in another
 * is treated as open and marked changed mid-read. A selection that cannot be
 * read throws `SelectionUnreadable`.
 */
export async function traverse(
  reader: TrackerReader,
  options: TraverseOptions = {},
): Promise<ImportGraph> {
  const max = options.maxIssues ?? DEFAULT_MAX_ISSUES;
  const nodes = new Map<string, GraphNode>();
  const queue: string[] = [];
  const readAlready = new Set<string>();

  /** Records one observation of an issue; true when it is new and should be read. */
  const observe = (issue: SourceIssue, selected: boolean): boolean => {
    const known = nodes.get(issue.id);
    if (known) {
      if (known.issue.done !== issue.done) {
        // A finished issue that is open elsewhere is open: blockers behind it may hold work.
        known.issue = { ...known.issue, done: false };
        // i18n-exempt: reason served to the agent that shows the preview
        known.incomplete ??= {
          reason: "changed-mid-read",
          detail: "the tracker reported it both finished and open",
        };
        // An issue held back by the limit stays unread: a conflicting status buys no extra read.
        if (known.incomplete?.reason !== "cap-reached") queue.push(issue.id);
      }
      if (selected) known.selected = true;
      return false;
    }
    if (nodes.size >= max && !issue.done) {
      nodes.set(issue.id, {
        issue,
        selected,
        blockedBy: [],
        // i18n-exempt: reason served to the agent that shows the preview
        incomplete: { reason: "cap-reached", detail: `the ${max} issue limit was reached` },
      });
      return false;
    }
    nodes.set(issue.id, { issue, selected, blockedBy: [] });
    return true;
  };

  const selected = await allPages((cursor) => reader.select(cursor), true);
  // A selection that cannot be exhausted is no selection: filing the part read would pass for the whole.
  if (selected.gap) throw new SelectionUnreadable(selected.gap.detail);
  const selection: string[] = [];
  for (const issue of selected.issues) {
    const isNew = !nodes.has(issue.id);
    if (observe(issue, true) && isNew) queue.push(issue.id);
    if (isNew) selection.push(issue.id);
  }
  for (let at = 0; at < queue.length; at++) {
    const id = queue[at] as string;
    const node = nodes.get(id) as GraphNode;
    if (node.issue.done || readAlready.has(id)) continue;
    if (readAlready.size >= max) {
      // i18n-exempt: reason served to the agent that shows the preview
      node.incomplete ??= { reason: "cap-reached", detail: `the ${max} issue limit was reached` };
      continue;
    }
    readAlready.add(id);
    const read = await allPages((cursor) => reader.blockedBy(id, cursor), false);
    if (read.gap) node.incomplete = read.gap;
    for (const blocker of read.issues) {
      if (!node.blockedBy.includes(blocker.id)) node.blockedBy.push(blocker.id);
      if (observe(blocker, false)) queue.push(blocker.id);
    }
  }
  return { tracker: reader.tracker, instance: reader.instance, nodes, selection };
}
