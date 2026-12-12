import {
  type ComputerResourceReading,
  TASK_WORK_WINDOW_MS,
  type TaskWork,
} from "@shared/resources";
import type { ProcessReading } from "./processResources";
import { nextQuietStretch, type QuietStretch } from "./quietStretch";

/**
 * A program must have lived this long to count as work that ended: a wait
 * loop's `sleep` and `pgrep` begin and end every half minute and say nothing
 * about the work beside them.
 */
export const ENDED_AFTER_LIVED_MS = 60_000;

/** An ended program is kept this long, then forgotten. */
const ENDED_KEPT_MS = 3_600_000;
const NAMES_KEPT = 8;

type Seen = { name?: string; first: number; last: number };
type TaskState = {
  stretch?: QuietStretch;
  /** Processor time spent by the task's programs between two tables, with the table's time. */
  spent: { from: number; at: number; ms: number }[];
  /** When the last table was read; absent before the first. */
  prevAt?: number;
  /** Each program's processor time at the last table, by process number and birth. */
  cpu: Map<string, number>;
  /** False once a program's processor time was unreadable in the window. */
  readable: boolean;
  seen: Map<string, Seen>;
  firstAt: number;
  ended?: { name: string; at: number; livedMs: number };
};

/**
 * What each task's programs are doing, from the process tables the sampler
 * already reads, on its monotonic clock. Ownership is `ProcessAttribution`'s;
 * quiet is `nextQuietStretch`'s, the rule the heavy-run line's quiet runs use.
 */
export class TaskWorkTracker {
  private readonly tasks = new Map<string, TaskState>();

  /**
   * Moves every task on by one table. `table` is null when the table could not
   * be read, which changes nothing: not knowing is neither work nor its end.
   */
  update(table: ProcessReading[] | null, owners: ReadonlyMap<number, string>, at: number): void {
    if (!table) return;
    const groups = new Map<string, ProcessReading[]>();
    for (const row of table) {
      const owner = owners.get(row.pid);
      if (owner) groups.set(owner, [...(groups.get(owner) ?? []), row]);
    }
    for (const id of groups.keys()) if (!this.tasks.has(id)) this.tasks.set(id, fresh(at));
    for (const [id, state] of this.tasks) {
      const rows = groups.get(id) ?? [];
      this.move(state, rows, at);
      const idle = rows.length === 0 && (!state.ended || at - state.ended.at > ENDED_KEPT_MS);
      if (idle) this.tasks.delete(id);
    }
  }

  private move(state: TaskState, rows: ProcessReading[], at: number): void {
    const keyOf = (row: ProcessReading) => `${row.pid}:${row.started}`;
    const now = new Map(rows.map((row) => [keyOf(row), row]));
    for (const [key, seen] of state.seen) {
      if (now.has(key)) continue;
      state.seen.delete(key);
      const lived = seen.last - seen.first;
      if (seen.name && lived >= ENDED_AFTER_LIVED_MS && (!state.ended || at >= state.ended.at))
        state.ended = { name: seen.name, at, livedMs: lived };
    }
    for (const [key, row] of now) {
      const seen = state.seen.get(key);
      if (seen) seen.last = at;
      else state.seen.set(key, { ...(row.name ? { name: row.name } : {}), first: at, last: at });
    }
    const unread = rows.some((row) => row.cpuMs === undefined);
    let spent = 0;
    const cpu = new Map<string, number>();
    for (const row of rows) {
      const ms = row.cpuMs ?? 0;
      cpu.set(keyOf(row), ms);
      // A program new since the last table counts all it has used, as `nextQuietStretch` counts it.
      spent += Math.max(0, ms - (state.cpu.get(keyOf(row)) ?? 0));
    }
    state.readable = !unread;
    if (state.prevAt !== undefined) state.spent.push({ from: state.prevAt, at, ms: spent });
    state.prevAt = at;
    state.cpu = cpu;
    const edge = at - TASK_WORK_WINDOW_MS;
    while (state.spent.length > 0 && (state.spent[0]?.at ?? at) <= edge) state.spent.shift();
    state.stretch = nextQuietStretch(state.stretch, rows, at);
  }

  facts(taskId: string, at: number): TaskWork | undefined {
    const state = this.tasks.get(taskId);
    if (!state) return undefined;
    const counts = new Map<string, number>();
    for (const seen of state.seen.values())
      if (seen.name) counts.set(seen.name, (counts.get(seen.name) ?? 0) + 1);
    const programs = [...counts]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, NAMES_KEPT)
      .map(([name]) => name);
    const windowMs = Math.min(TASK_WORK_WINDOW_MS, Math.max(0, Math.floor(at - state.firstAt)));
    const covered = state.spent.reduce((sum, entry) => sum + entry.ms, 0);
    const span = (state.spent.at(-1)?.at ?? 0) - (state.spent[0]?.from ?? 0);
    const stretch = state.stretch;
    return {
      programs,
      windowMs,
      ...(state.readable && span > 0 ? { cpuCores: covered / span } : {}),
      ...(stretch?.worked ? { quietMs: Math.max(0, Math.floor(stretch.at - stretch.since)) } : {}),
      ...(state.ended
        ? {
            lastEnded: {
              name: state.ended.name,
              agoMs: Math.max(0, Math.floor(at - state.ended.at)),
              livedMs: Math.floor(state.ended.livedMs),
            },
          }
        : {}),
    };
  }
}

function fresh(at: number): TaskState {
  return { spent: [], cpu: new Map(), readable: true, seen: new Map(), firstAt: at };
}

/**
 * A task's work facts from its computer's last reading of the resources, when
 * the reading is fresh and its process table was sampled: a stale reading, a
 * failed one or an older computer that sends none gives nothing, never zero use.
 */
export function workFromReading(
  reading: ComputerResourceReading,
  taskId: string,
): TaskWork | undefined {
  if (reading.status !== "fresh" || reading.observation.status !== "sampled") return undefined;
  const processes = reading.observation.processes;
  if (processes?.status !== "sampled") return undefined;
  return processes.tasks.find((share) => share.taskId === taskId)?.work;
}
