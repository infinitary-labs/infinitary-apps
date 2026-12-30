import {
  allowanceResetOf,
  type Forge,
  ForgeAllowanceSpent,
  type WatchedChecks,
  type WatchedRun,
} from "../forge";
import { forRound } from "../forge/hostCalls";
import { ROUND_SLOW_MS, WatchGate } from "./watchGate";

/**
 * Where a watched run or version lives: its project, by an id one look's asks share, and its forge.
 * `fork` names the contribution fork a run's REST read tries when the project does not hold it.
 */
export type WatchedPlace = { project: string; forge: Forge; fork?: string };

/** One watched version's part of a round's batched read; undefined when the host left it out. */
export type VersionAsk = { version: string; read: Promise<WatchedChecks | undefined> };

/** One round's run reads: a run several tasks watch is asked about once, batched or not. */
export type RunRound = {
  /** The batched reading; undefined when the host left the run out or does not batch. */
  batched(taskId: string, runId: number): Promise<WatchedRun | undefined>;
  /** Today's reads of the run, which every wake is built from. */
  read(taskId: string, runId: number): Promise<WatchedRun>;
};

/**
 * The reads of watched runs and pushed versions, asked together
 * (docs/forge.md, "Batched watch reads"). The run watch and the check watch
 * hand it what is due at one look, it asks each project's host once for all of
 * it, and each watch takes its own item. A host with no batched read, and an
 * item left out of one, leave the watch to the reads it always made.
 *
 * A sign-in's standing watches read in rounds, whose pace is `WatchGate`'s.
 *
 * A rate limit refusal of any of these reads holds every one through the
 * same sign-in until the time the host named, so the round never asks again
 * item by item. The hold is in memory: after a restart each refused watch
 * still keeps its own saved next read. On a host whose calls all spend one
 * allowance (`Forge.sharedAllowance`), a hold that ends first lets the merges
 * the person approved run, and the reads follow once those have settled.
 */
export class WatchRound {
  private readonly holds = new Map<string, Hold>();

  constructor(
    private readonly host: {
      /** The project a task's workflow runs are read in. */
      runPlace(taskId: string): WatchedPlace | undefined;
      /** The project a task's change is read in. */
      changePlace(taskId: string): WatchedPlace | undefined;
      readRun(taskId: string, runId: number): Promise<WatchedRun>;
      /** The approved merges a refusal stopped. Absent = none goes first. */
      stoppedMerges?: { taskIds(): readonly string[]; run(taskId: string): Promise<void> };
    },
    private readonly gate = new WatchGate(),
  ) {}

  /** Whether the task's run watches read at `now`; ask it last, since the first yes begins the round. */
  runsJoin(taskId: string, now: number): boolean {
    return this.joins(this.host.runPlace(taskId)?.forge, now);
  }

  /** Whether the task's standing check watch reads at `now`, as `runsJoin` says it. */
  changeJoins(taskId: string, now: number): boolean {
    return this.joins(this.host.changePlace(taskId)?.forge, now);
  }

  /** Whether a refusal holds the task's change reads: what a read outside the rounds, such as a quiet refresh, waits for. */
  changeHeld(taskId: string, now: number): boolean {
    return this.anyHeld(now) && this.heldAt(this.host.changePlace(taskId)?.forge, now);
  }

  /** When a read outside the rounds may go through this sign-in again; undefined when it may now. */
  heldUntil(forge: Forge, now: number): number | undefined {
    if (!this.anyHeld(now) || !this.heldAt(forge, now)) return undefined;
    return this.holds.get(signInOf(forge))?.until;
  }

  askRuns(due: readonly { taskId: string; runId: number }[], now: number): RunRound {
    const places = new Map(due.map(({ taskId }) => [taskId, this.host.runPlace(taskId)]));
    const batches = this.ask(
      due.map(({ taskId, runId }) => ({ place: places.get(taskId), item: runId })),
      (forge) => forge.watchedRuns?.bind(forge),
    );
    const single = new Map<string, Promise<WatchedRun>>();
    return {
      batched: async (taskId, runId) =>
        (await batches.get(places.get(taskId)?.project ?? ""))?.get(runId),
      read: (taskId, runId) => {
        const place = places.get(taskId);
        if (!place) return this.host.readRun(taskId, runId);
        // Without the fork, a task that has none would answer "gone" for one whose fork holds the run.
        const key = `${place.project} ${place.fork ?? ""}:${runId}`;
        const known = single.get(key);
        if (known) return known;
        const read = this.through(place.forge, now, () => this.host.readRun(taskId, runId));
        single.set(key, read);
        return read;
      },
    };
  }

  /** The round's version asks, by task: each task's reading is handed its own. */
  askVersions(due: readonly { taskId: string; version: string }[]): Map<string, VersionAsk> {
    const places = new Map(due.map(({ taskId }) => [taskId, this.host.changePlace(taskId)]));
    const batches = this.ask(
      due.map(({ taskId, version }) => ({ place: places.get(taskId), item: version })),
      (forge) => forge.watchedChecks?.bind(forge),
    );
    return new Map(
      due.flatMap(({ taskId, version }) => {
        const batch = batches.get(places.get(taskId)?.project ?? "");
        if (!batch) return [];
        const read = batch.then((answered) => answered.get(version));
        // A reading that ends before it needs its checks never takes this answer.
        read.catch(() => undefined);
        return [[taskId, { version, read }] as const];
      }),
    );
  }

  /** Makes one of the round's reads unless its sign-in is held, and holds it when the host refuses. */
  async through<T>(forge: Forge, now: number, read: () => Promise<T>): Promise<T> {
    const hold = this.holds.get(signInOf(forge));
    if (hold && hold.until > now) throw new ForgeAllowanceSpent(hold.until, hold.why);
    try {
      return await read();
    } catch (caught) {
      this.refused(forge, caught);
      throw caught;
    }
  }

  /** A read on the round was refused: its sign-in's reads wait when that was for the rate limit. */
  refused(forge: Forge, caught: unknown): void {
    const until = allowanceResetOf(caught);
    // Any other host that reads one item at a time keeps each watch's own wait.
    if (until === undefined || !(forge.watchedRuns || forge.sharedAllowance)) return;
    const key = signInOf(forge);
    if ((this.holds.get(key)?.until ?? 0) < until)
      this.holds.set(key, {
        until,
        why: caught instanceof Error ? caught.message : "",
        ...(forge.sharedAllowance ? { mergesFirst: true as const } : {}),
      });
  }

  /** One batched read per project of everything asked there, each item named once. */
  private ask<I, A>(
    asks: readonly { place: WatchedPlace | undefined; item: I }[],
    reader: (forge: Forge) => ((items: readonly I[]) => Promise<Map<I, A>>) | undefined,
  ): Map<string, Promise<Map<I, A>>> {
    const projects = new Map<string, { forge: Forge; items: Set<I> }>();
    for (const { place, item } of asks) {
      if (!place) continue;
      const project = projects.get(place.project) ?? { forge: place.forge, items: new Set<I>() };
      project.items.add(item);
      projects.set(place.project, project);
    }
    const batches = new Map<string, Promise<Map<I, A>>>();
    for (const [project, { forge, items }] of projects) {
      const read = reader(forge);
      if (!read) continue;
      const batch = forRound(() => read([...items])).catch((caught: unknown) => {
        this.refused(forge, caught);
        throw caught;
      });
      batch.catch(() => undefined);
      batches.set(project, batch);
    }
    return batches;
  }

  private joins(forge: Forge | undefined, now: number): boolean {
    if (!forge) return true;
    if (this.anyHeld(now) && this.heldAt(forge, now)) return false;
    return this.gate.joinsRound(signInOf(forge), now);
  }

  private anyHeld(now: number): boolean {
    for (const [key, hold] of this.holds) {
      if (hold.until > now) continue;
      this.holds.delete(key);
      if (hold.mergesFirst) this.runStoppedMerges(key, hold.why, now);
    }
    return this.holds.size > 0;
  }

  /** The sign-in's reads wait for its stopped merges, never past `ROUND_SLOW_MS`. */
  private runStoppedMerges(key: string, why: string, now: number): void {
    const merges = this.host.stoppedMerges;
    const stopped = (merges?.taskIds() ?? []).filter((taskId) => {
      const forge = this.host.changePlace(taskId)?.forge;
      return forge !== undefined && signInOf(forge) === key;
    });
    if (!merges || stopped.length === 0) return;
    const hold: Hold = { until: now + ROUND_SLOW_MS, why };
    this.holds.set(key, hold);
    void Promise.allSettled(stopped.map((taskId) => merges.run(taskId))).then(() => {
      if (this.holds.get(key) === hold) this.holds.delete(key);
    });
  }

  private heldAt(forge: Forge | undefined, now: number): boolean {
    return forge !== undefined && (this.holds.get(signInOf(forge))?.until ?? 0) > now;
  }
}

type Hold = {
  until: number;
  why: string;
  /** Once over, the approved merges it stopped go before the reads. */
  mergesFirst?: true;
};

function signInOf(forge: Forge): string {
  return forge.signInKey?.() ?? forge.host ?? "";
}
