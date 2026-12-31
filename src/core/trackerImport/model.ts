/**
 * The typed facts of a tracker import (docs/tracker-import.md): what a
 * tracker reader hands the traversal, and what the traversal, the preview
 * and the filing plan hand on. Nothing here judges what an issue means; a
 * reader maps one tracker's fields onto these facts and the rest is graph
 * arithmetic.
 */

export type TrackerKind = "linear" | "jira" | "github-projects";

/** One issue as its tracker names it: `id` is the tracker's stable id, `key` the human one. */
export type SourceIssue = {
  id: string;
  key: string;
  title: string;
  url?: string | undefined;
  /** Finished, so it blocks nothing; its own blockers are never read. */
  done: boolean;
};

export type IssuePage = {
  issues: SourceIssue[];
  /** Set when part of the page could not be read: the readable issues stay in `issues`, the branch is incomplete. */
  unread?: { reason: IncompleteReason; detail: string } | undefined;
  /** The cursor of the next page; absent on the last. */
  next?: string | undefined;
  /**
   * A token that changes when the issue changed between pages. A reader that
   * has none leaves it out and the read is not checked for change.
   */
  revision?: string | undefined;
};

/** Why a branch could not be read to its end. */
export type IncompleteReason =
  | "access-denied"
  | "unsupported-link"
  | "changed-mid-read"
  | "cap-reached"
  | "unreadable";

/** Thrown by a reader when one issue's blockers cannot be read; the traversal marks that branch incomplete. */
export class BranchUnreadable extends Error {
  constructor(
    readonly reason: IncompleteReason,
    detail: string,
  ) {
    super(detail);
    this.name = "BranchUnreadable";
  }
}

/** Thrown by a reader when the chosen selection itself cannot be read: nothing can be previewed. */
export class SelectionUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SelectionUnreadable";
  }
}

/**
 * The read-only door to one tracker. It has no method that writes: a reader
 * is built over a call that can only read (`adapters.ts`), so an import never
 * changes the tracker.
 */
export interface TrackerReader {
  readonly tracker: TrackerKind;
  /**
   * The tracker instance the ids belong to: a Jira site's host, a Linear
   * workspace, a GitHub host. The same numeric id in two instances is two issues.
   */
  readonly instance: string;
  /** One page of the issues the selection (an epic, board, sprint or saved view) names. */
  select(cursor?: string): Promise<IssuePage>;
  /** One page of the issues that block `id`. */
  blockedBy(id: string, cursor?: string): Promise<IssuePage>;
}

/** The label tracker-written words carry between marks they could not forge. */
export const TRACKER_DATA_LABEL = "tracker-data";

/** The marker prefix of a task an import filed: its identity, the source id hashed to fit a marker. */
export const IDENTITY_MARKER = "ti:";

/**
 * What a retired task keeps of its identity: no re-import finds it again, but its title is still
 * the tracker's words, so the readers that mark imported titles still do.
 */
export const RETIRED_MARKER = "tx:";

/** The id a source issue keeps across imports, scoped to its tracker instance. */
export function sourceId(tracker: TrackerKind, instance: string, id: string): string {
  return `${tracker}:${instance}:${id}`;
}

export type GraphNode = {
  issue: SourceIssue;
  /** In the chosen selection, not only reached upstream. */
  selected: boolean;
  /** Blocker ids, each once. */
  blockedBy: string[];
  incomplete?: { reason: IncompleteReason; detail: string } | undefined;
};

export type ImportGraph = {
  tracker: TrackerKind;
  instance: string;
  /** By the issue's stable id (not its `sourceId`). */
  nodes: Map<string, GraphNode>;
  /** Selected ids in the order the tracker listed them. */
  selection: string[];
};
