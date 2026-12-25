import {
  allowanceResetOf,
  type Forge,
  ForgeAllowanceSpent,
  type WatchedChecks,
  type WatchedRun,
} from "../forge";

/** Where a watched run or version lives: its project, by an id one tick's asks share, and its forge. */
export type WatchedPlace = { project: string; forge: Forge };

/** One tick's run reads: a run several tasks watch is asked about once, batched or not. */
export type RunRound = {
  /** The batched reading; undefined when the host left the run out or does not batch. */
  batched(taskId: string, runId: number): Promise<WatchedRun | undefined>;
  /** Today's reads of the run, which every wake is built from. */
  read(taskId: string, runId: number): Promise<WatchedRun>;
};

/**
 * The minute's reads of watched runs and pushed versions, asked together
 * (docs/forge.md, "Batched watch reads"). The run watch and the check watch
 * hand it what is due on a tick, it asks each project's host once for all of
 * it, and each watch takes its own item. A host with no batched read, and an
 * item left out of one, leave the watch to the reads it always made.
 *
 * A rate limit refusal of any of these reads holds every one through the
 * same sign-in until the time the host named, so the round never asks again
 * item by item. The hold is in memory: after a restart each refused watch
 * still keeps its own saved next read.
 */
export class WatchRound {
  private readonly holds = new Map<string, { until: number; why: string }>();
  /** This tick's version asks, by task, until the task's reading takes its own. */
  private versionAsks = new Map<
    string,
    { version: string; read: Promise<WatchedChecks | undefined> }
  >();

  constructor(
    private readonly host: {
      /** The project a task's workflow runs are read in. */
      runPlace(taskId: string): WatchedPlace | undefined;
      /** The project a task's change is read in. */
      changePlace(taskId: string): WatchedPlace | undefined;
      readRun(taskId: string, runId: number): Promise<WatchedRun>;
    },
  ) {}

  runsHeld(taskId: string, now: number): boolean {
    return this.anyHeld(now) && this.heldAt(this.host.runPlace(taskId)?.forge, now);
  }

  changeHeld(taskId: string, now: number): boolean {
    return this.anyHeld(now) && this.heldAt(this.host.changePlace(taskId)?.forge, now);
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
        const key = `${place.project}:${runId}`;
        const known = single.get(key);
        if (known) return known;
        const read = this.through(place.forge, now, () => this.host.readRun(taskId, runId));
        single.set(key, read);
        return read;
      },
    };
  }

  askVersions(due: readonly { taskId: string; version: string }[], now: number): void {
    const places = new Map(due.map(({ taskId }) => [taskId, this.host.changePlace(taskId)]));
    const batches = this.ask(
      due.map(({ taskId, version }) => ({ place: places.get(taskId), item: version })),
      (forge) => forge.watchedChecks?.bind(forge),
    );
    this.versionAsks = new Map(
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

  /** The task's version ask of this tick, taken once: a later read outside the tick makes its own reads. */
  takeVersion(
    taskId: string,
  ): { version: string; read: Promise<WatchedChecks | undefined> } | undefined {
    const ask = this.versionAsks.get(taskId);
    this.versionAsks.delete(taskId);
    return ask;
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
    // A host that reads one item at a time keeps each watch's own wait.
    if (until === undefined || !forge.watchedRuns) return;
    const key = signInOf(forge);
    if ((this.holds.get(key)?.until ?? 0) < until)
      this.holds.set(key, { until, why: caught instanceof Error ? caught.message : "" });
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
      const batch = read([...items]).catch((caught: unknown) => {
        this.refused(forge, caught);
        throw caught;
      });
      batch.catch(() => undefined);
      batches.set(project, batch);
    }
    return batches;
  }

  private anyHeld(now: number): boolean {
    for (const [key, hold] of this.holds) if (hold.until <= now) this.holds.delete(key);
    return this.holds.size > 0;
  }

  private heldAt(forge: Forge | undefined, now: number): boolean {
    return forge !== undefined && (this.holds.get(signInOf(forge))?.until ?? 0) > now;
  }
}

function signInOf(forge: Forge): string {
  return forge.signInKey?.() ?? forge.host ?? "";
}
