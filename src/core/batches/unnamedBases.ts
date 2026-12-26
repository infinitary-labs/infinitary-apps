import type { BatchChange, BatchRecord } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import type { BatchesOptions } from "./batches";
import { declarationsOf } from "./line";
import { unread } from "./stackReplay";

/** The task a change goes right behind and that task's branch, as `BatchChange` names them. */
export type UnnamedBase = Required<Pick<BatchChange, "after" | "base">>;

const keyOf = (change: BatchChange) => `${change.taskId} ${change.head}`;

/**
 * The changes in line whose crewmate moved their branch onto another task's
 * version, which no record names (docs/forge.md, "Batches of your own"): each
 * is marked as built on that task, so the line and the combine treat it as one
 * whose record does. A mark stays with its version: a task that closes unmerged
 * after it is then the base that closed, whose work never goes in with the change.
 */
export class UnnamedBases {
  /**
   * What each version in line was last found to sit on, for one set of
   * changes in the line and the open batch: another task's approval, which
   * is what makes its version count, comes with its change joining them.
   */
  private readonly found = new Map<
    string,
    { at: string; bases: Map<string, UnnamedBase | undefined> }
  >();

  constructor(
    private readonly host: {
      options: Pick<BatchesOptions, "unnamedBase">;
      save: (repoId: string, record: BatchRecord) => BatchRecord;
      stillAt: (repo: RepoView) => boolean;
    },
  ) {}

  /** The changes in line that name no base and are not a declared fix, an outside pull request or one stacked on a branch. */
  private unnamed(record: BatchRecord): BatchChange[] {
    return record.line.filter(
      (change) =>
        change.after === undefined &&
        change.base === undefined &&
        change.fork === undefined &&
        change.heldBase === undefined &&
        declarationsOf(record, change).length === 0,
    );
  }

  /** Whether `mark` has something to read or to write, so a pass with neither waits on nothing. */
  asks(repo: RepoView, record: BatchRecord): boolean {
    if (!this.host.options.unnamedBase) return false;
    const unnamed = this.unnamed(record);
    if (unnamed.length === 0) return false;
    const bases = this.basesAt(repo, record);
    return unnamed.some((change) => !bases.has(keyOf(change)) || bases.get(keyOf(change)));
  }

  private basesAt(repo: RepoView, record: BatchRecord): Map<string, UnnamedBase | undefined> {
    const at = JSON.stringify(
      [...(record.open?.members ?? []), ...record.line].map(({ taskId, head }) => [taskId, head]),
    );
    const known = this.found.get(repo.id);
    if (known?.at === at) return known.bases;
    const bases = new Map<string, UnnamedBase | undefined>();
    this.found.set(repo.id, { at, bases });
    return bases;
  }

  /**
   * The record with each such change marked. A read the time limit cut ends
   * the pass, as the combine's own does, so no batch forms without the answer;
   * a branch that cannot be read otherwise is the combine's to judge, and is
   * read again next time.
   */
  async mark(repo: RepoView, record: BatchRecord): Promise<BatchRecord> {
    const read = this.host.options.unnamedBase;
    if (!read) return record;
    const bases = this.basesAt(repo, record);
    let next = record;
    for (const change of this.unnamed(record)) {
      const key = keyOf(change);
      if (!bases.has(key)) {
        const base = await read(change, repo).catch(unread);
        if (base === null) continue;
        bases.set(key, base);
      }
      const base = bases.get(key);
      if (!base) continue;
      next = {
        ...next,
        line: next.line.map((entry) =>
          entry.taskId === change.taskId && entry.head === change.head
            ? { ...entry, ...base }
            : entry,
        ),
      };
    }
    return next === record || !this.host.stillAt(repo) ? record : this.host.save(repo.id, next);
  }
}
