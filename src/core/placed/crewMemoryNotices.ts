import { randomUUID } from "node:crypto";
import { uptime } from "node:os";
import { type CrewMemoryEvent, reachesSlowedWake } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import type { TypedWake } from "../orchestrator/wakes";

const ONCE_PREFIX = "crew-memory:";
const SLOWED_WAKE = "crew-memory-slowed:";
const MS_PER_SECOND = 1000;
const DECIMAL = 10;

/** The least time between two wakes about slowing for one task, whichever computers slowed it. */
export const SLOWED_WAKE_EVERY_MS = 60 * 60_000;

export type CrewMemoryFacts = {
  kind: "crew-memory";
  /** The computer whose system held, refused or stopped the program, as the captain names it. */
  label: string;
  event: CrewMemoryEvent["kind"];
  /** A held event where Windows refused a program more memory at the ceiling. */
  refused?: true;
  program?: string;
  memoryBytes: number;
  /** The most memory the refused run had committed (`CrewMemoryEvent.committedPeakBytes`). */
  committedPeakBytes?: number;
  /** That computer's heavy-run line is off, so a declaration there holds nothing back. */
  lineOff?: true;
  ceilingBytes: number;
};

/** The names kept on each task's lane, across restarts. */
type WakeLane = {
  /** Records the once-name; false when it was already there. */
  recordOnce: (taskId: string, once: string) => boolean;
  /** The names that start with `prefix`. */
  wokenNames: (taskId: string, prefix: string) => string[];
};

/** Where an event was read: its once-name, and its computer as the captain names it. */
type Seen = { once: string; label: string; lineOff: boolean };

/** One report of a slowed task: its facts, and the once-name its event goes by. */
type SlowedReport = { facts: CrewMemoryFacts; name: string };

/**
 * Writes one Activity line on a task for each time the kernel held its programs
 * at the crew's memory ceiling or stopped one of them (#480, INF-11789's plan,
 * part 2), or Windows refused one more memory there (part 3), and tells its
 * crewmate. A stop or a refusal is queued at once whatever the limits below,
 * since a program failed. Slowing only advises, so it wakes a crewmate whose task
 * reaches the wake limit (`reachesSlowedWake`), at most once in `SLOWED_WAKE_EVERY_MS` (#2950).
 * The crewmate decides what to do; nothing here stops, pauses or slows a
 * program. The first mate's own shell's programs belong to no task, so nobody
 * is told.
 */
export class CrewMemoryNotices {
  /** What this run of the app has judged: an event, and a slowed one again once its report is large. */
  private readonly judged = new Set<string>();
  /**
   * Names this run's wakes about slowing, each with its uptime. Only one run's
   * uptimes are compared: another run's may come from another clock, even on
   * one machine, since a container can keep its own.
   */
  private readonly wakes = `${SLOWED_WAKE}${randomUUID()}:`;
  private readonly startedMs: number;

  constructor(
    private readonly options: {
      /** Whether the task is open or active, so a crewmate can hear it. */
      open: (taskId: string) => boolean;
      lane: WakeLane;
      /** Writes the task's Activity line. */
      activity: (taskId: string, facts: CrewMemoryFacts) => void;
      /** Queues the wake, and its `once` on the task's lane in the same transaction. */
      steer: (taskId: string, wake: TypedWake) => unknown;
      /** Milliseconds since this computer started, which no change of its clock moves. */
      uptimeMs?: () => number;
    },
  ) {
    this.startedMs = this.uptimeMs();
  }

  observe(view: ComputerResourcesView): void {
    for (const { computerId, label, load } of view.computers)
      for (const event of load?.crew?.events ?? [])
        this.judge(event, {
          once: `${ONCE_PREFIX}${computerId ?? "home"}:${event.id}`,
          label,
          lineOff: load?.scheduler === "off",
        });
  }

  private judge(event: CrewMemoryEvent, { once, ...seen }: Seen): void {
    const slowed = event.kind === "held" && !event.refused;
    const large = slowed && reachesSlowedWake(event);
    const judging = large ? `${once}:large` : once;
    if (this.judged.has(judging) || !this.options.open(event.taskId)) return;
    this.judged.add(judging);
    const facts = factsOf(event, seen);
    const fresh = this.options.lane.recordOnce(event.taskId, once);
    if (fresh) this.options.activity(event.taskId, facts);
    if (large) this.steerSlowed(event.taskId, { facts, name: once });
    else if (fresh && !slowed) this.options.steer(event.taskId, { facts });
  }

  /**
   * Wakes a slowed task unless less than `SLOWED_WAKE_EVERY_MS` surely passed
   * since its last such wake; one from before this run counts as sent when this
   * run started. A computer can repeat a report for longer than that, so
   * whether it woke or was held back is kept, and a restart judges it no more.
   */
  private steerSlowed(taskId: string, report: SlowedReport): void {
    const { lane, steer } = this.options;
    const held = `${report.name}:held-back`;
    const names = lane.wokenNames(taskId, SLOWED_WAKE);
    if (names.some((name) => name.endsWith(`:${report.name}`))) return;
    if (lane.wokenNames(taskId, held).length > 0) return;
    const now = this.uptimeMs();
    const ours = names
      .filter((name) => name.startsWith(this.wakes))
      .map((name) => Number.parseInt(name.slice(this.wakes.length), DECIMAL));
    if (names.length > 0 && now - Math.max(this.startedMs, ...ours) < SLOWED_WAKE_EVERY_MS)
      lane.recordOnce(taskId, held);
    else steer(taskId, { facts: report.facts, once: `${this.wakes}${now}:${report.name}` });
  }

  private uptimeMs(): number {
    return (this.options.uptimeMs ?? (() => Math.floor(uptime() * MS_PER_SECOND)))();
  }
}

function factsOf(event: CrewMemoryEvent, { label, lineOff }: Omit<Seen, "once">): CrewMemoryFacts {
  return {
    kind: "crew-memory",
    label,
    event: event.kind,
    ...(event.refused ? { refused: true as const } : {}),
    ...(event.program === undefined ? {} : { program: event.program }),
    memoryBytes: event.memoryBytes,
    ...(event.committedPeakBytes === undefined
      ? {}
      : { committedPeakBytes: event.committedPeakBytes }),
    ...(event.refused && lineOff ? { lineOff: true as const } : {}),
    ceilingBytes: event.ceilingBytes,
  };
}
