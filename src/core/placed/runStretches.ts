import type { LoadRun } from "@shared/load";
import {
  fillsGraphics,
  type GraphicsReading,
  type GraphicsStretch,
  nextGraphicsStretch,
} from "./graphicsStretch";
import type { MemorySize } from "./heldMemory";
import type { Held } from "./loadRunCalls";
import {
  type MemoryStretch,
  nextMemoryStretch,
  nextProcessorWindow,
  overAsk,
  type ProcessorWindow,
} from "./overAsk";
import type { ProcessReading } from "./processResources";
import { nextQuietStretch, type QuietStretch } from "./quietStretch";

type Groups = ReadonlyMap<string, readonly ProcessReading[]>;

/** Each hold's programs in one process table, by hold id; a hold with none is left out. */
export function heldGroups(
  held: readonly Held[],
  processes: readonly ProcessReading[],
): Map<string, ProcessReading[]> {
  const groups = new Map<string, ProcessReading[]>();
  for (const row of processes) {
    const id = held.find((one) => one.pid === row.group)?.id;
    if (!id) continue;
    const rows = groups.get(id);
    if (rows) rows.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

/**
 * Running holds that have a living stopped (`T`) process either in their own
 * process group or among their descendants in a child process group (such as
 * `timeout` placing the program in a sub-group while the supervisor sleeps).
 */
export function stoppedHeldGroups(
  running: readonly Held[],
  processes: readonly ProcessReading[],
): Set<string> {
  const byGroup = new Map<number, string>();
  for (const held of running) byGroup.set(held.pid, held.id);
  const byPid = new Map<number, ProcessReading>();
  for (const row of processes) byPid.set(row.pid, row);
  const stopped = new Set<string>();
  for (const row of processes) {
    if (row.exited || row.stopped !== true) continue;
    const direct = byGroup.get(row.group);
    if (direct) {
      stopped.add(direct);
      continue;
    }
    const seen = new Set<number>([row.pid]);
    let current: ProcessReading | undefined = row;
    while (current && current.parent > 1 && !seen.has(current.parent)) {
      seen.add(current.parent);
      current = byPid.get(current.parent);
      if (!current) break;
      const owner = byGroup.get(current.group);
      if (owner) {
        stopped.add(owner);
        break;
      }
    }
  }
  return stopped;
}

/**
 * How long each running hold has been quiet, how long over its ask, and how long
 * the graphics chip has been full under it, by hold id. In memory only, so a restart starts each again.
 */
export class RunStretches {
  private readonly quiet = new Map<string, QuietStretch>();
  private readonly over = new Map<
    string,
    { memory?: MemoryStretch; processors?: ProcessorWindow }
  >();
  private readonly graphics = new Map<string, GraphicsStretch>();

  /** Moves the quiet stretch of each of `running` on by one process table (`nextQuietStretch`). */
  readQuiet(
    running: readonly Held[],
    groups: Groups,
    at: number,
    processes?: readonly ProcessReading[],
  ): void {
    const stopped = processes ? stoppedHeldGroups(running, processes) : undefined;
    const live = new Set<string>();
    for (const { id } of running) {
      const next = nextQuietStretch(
        this.quiet.get(id),
        groups.get(id) ?? [],
        at,
        stopped?.has(id) ?? false,
      );
      if (!next) continue;
      live.add(id);
      this.quiet.set(id, next);
    }
    for (const id of this.quiet.keys()) if (!live.has(id)) this.quiet.delete(id);
  }

  /**
   * Moves the time each of `running` is over its ask on by one reading; with no
   * `measured`, by a reading that measured none.
   */
  readOver(
    running: readonly Held[],
    measured: { groups: Groups; memory: ReadonlyMap<string, MemorySize> } | undefined,
    at: number,
  ): void {
    const live = new Set<string>();
    for (const { id, demand } of running) {
      live.add(id);
      const last = this.over.get(id);
      const memory = nextMemoryStretch(last?.memory, demand, measured?.memory.get(id), at);
      const rows = measured?.groups.get(id) ?? [];
      const processors = nextProcessorWindow(last?.processors, rows, at);
      this.over.set(id, {
        ...(memory ? { memory } : {}),
        ...(processors ? { processors } : {}),
      });
    }
    for (const id of this.over.keys()) if (!live.has(id)) this.over.delete(id);
  }

  /**
   * Moves the time each of `running` has filled the graphics chip on by one
   * reading; with no `measured`, by a reading that measured none.
   */
  readGraphics(
    running: readonly Held[],
    measured: (Omit<GraphicsReading, "rows"> & { groups: Groups }) | undefined,
    at: number,
  ): void {
    const live = new Set<string>();
    for (const { id } of running) {
      live.add(id);
      const reading = measured && { ...measured, rows: measured.groups.get(id) ?? [] };
      const next = nextGraphicsStretch(this.graphics.get(id), reading, at);
      if (next) this.graphics.set(id, next);
    }
    for (const id of this.graphics.keys()) if (!live.has(id)) this.graphics.delete(id);
  }

  /** What a running hold's row says of each. */
  of({ id, demand }: Held): Pick<LoadRun, "quietMs" | "overAsk" | "fillsGraphics"> {
    const quiet = this.quiet.get(id);
    const measured = this.over.get(id);
    const over = overAsk(demand, measured?.memory, measured?.processors);
    const fills = fillsGraphics(this.graphics.get(id));
    return {
      ...(quiet && (quiet.worked || quiet.stopped)
        ? { quietMs: Math.floor(quiet.at - quiet.since) }
        : {}),
      ...(over ? { overAsk: over } : {}),
      ...(fills ? { fillsGraphics: fills } : {}),
    };
  }
}
