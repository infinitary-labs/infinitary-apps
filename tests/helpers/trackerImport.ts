import {
  BranchUnreadable,
  type IssuePage,
  type SourceIssue,
  type TrackerKind,
  type TrackerReader,
} from "../../src/core/trackerImport";

/**
 * A disposable tracker: a small in-memory issue graph a reader serves in pages
 * of two, so every list crosses a page boundary. Tests of the importer's
 * traversal, preview and filing read it.
 */
export type Spec = {
  issues: Record<string, { title?: string; done?: boolean }>;
  /** Blocker ids by issue id. */
  blockedBy: Record<string, string[]>;
  selection: string[];
  unreadable?: Record<string, "access-denied" | "unreadable">;
  /** Issues whose revision changes on the second page. */
  changing?: string[];
  instance?: string;
  tracker?: TrackerKind;
};

export function issue(spec: Spec, id: string): SourceIssue {
  return {
    id,
    key: id.toUpperCase(),
    title: spec.issues[id]?.title ?? `Title ${id}`,
    done: spec.issues[id]?.done ?? false,
  };
}

function paged(
  items: SourceIssue[],
  cursor: string | undefined,
  revision?: (page: number) => string,
): IssuePage {
  const at = Number(cursor ?? 0);
  const next = at + 2 < items.length ? String(at + 2) : undefined;
  return { issues: items.slice(at, at + 2), next, revision: revision?.(at / 2) };
}

export function reader(spec: Spec, calls: string[] = []): TrackerReader {
  return {
    tracker: spec.tracker ?? "linear",
    instance: spec.instance ?? "ws1",
    async select(cursor) {
      calls.push(`select ${cursor ?? ""}`);
      return paged(
        spec.selection.map((id) => issue(spec, id)),
        cursor,
      );
    },
    async blockedBy(id, cursor) {
      calls.push(`blockedBy ${id} ${cursor ?? ""}`);
      const failure = spec.unreadable?.[id];
      if (failure) throw new BranchUnreadable(failure, `${id} refused`);
      return paged(
        (spec.blockedBy[id] ?? []).map((b) => issue(spec, b)),
        cursor,
        spec.changing?.includes(id) ? (page) => `r${page}` : undefined,
      );
    },
  };
}
