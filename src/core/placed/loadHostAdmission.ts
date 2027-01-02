import { randomUUID } from "node:crypto";
import { type LoadDemand, type LoadEnding, NORMAL_PRIORITY } from "@shared/load";
import type { ResourceObservation } from "@shared/resources";
import { neverATasks } from "./groupOwners";
import { type LineEnded, type LinePeak, lineEndedOf } from "./loadEnded";
import { type LoadJobs, loadGroupExists } from "./loadGroup";
import type { LoadJournalEntry, LoadLine } from "./loadLine";
import {
  compareInLine,
  type InLine,
  type LineLevel,
  levelFacts,
  lineLevel,
  round,
} from "./loadOrder";
import { CANCELLED_WHY, type Held, type LoadCancel, matchesHeldLeader } from "./loadRunCalls";
import { messageOf } from "./loadStopped";
import { type ProcessReading, readProcesses } from "./processResources";
import { pressureBlocksAdmission } from "./resourceCapacity";

// i18n-exempt: a journal line for reading later, never shown in the window
const GROUP_ENDED_WHY = "its process group ended";
// i18n-exempt: a journal line for reading later, never shown in the window
const EXITED_WHY = "its program exited; the reservation drops to what its processes use";
const NORMAL_LEVEL = lineLevel(NORMAL_PRIORITY, false);
/** Placeholder `Held.started` when the process table was unreadable at `attach(pid)`. */
export const UNKNOWN_HOST_START = "unknown";

export type LoadDemandCheck =
  | { admit: true; status: "ready" }
  | {
      admit: true;
      status: "would-wait";
      reason: "line" | "capacity" | "disk";
      ahead: number;
      free?: { cpu: number; memoryBytes: number };
    }
  | { admit: true; status: "pressure"; pressure: string }
  | { admit: true; status: "readings-unavailable" }
  | { admit: false; status: "exceeds-computer"; maxMemoryBytes: number }
  | { admit: false; status: "moving" | "unavailable" };

export type HostAdmission = {
  readonly id: string;
  attach: (pid: number) => Promise<void>;
  exited: () => void;
  release: (why: string, ending?: Extract<LoadEnding, "cancelled" | "left">) => void;
  /** True once this unattached reservation was cancelled or released before spawning. */
  cancelled: () => boolean;
};

export type HostReservationOutcome =
  | { admitted: true; admission: HostAdmission }
  | { admitted: false; reason: "cancelled" | "moving" | "exceeds-computer" | "unavailable" };

export type HostReservation = {
  readonly id: string;
  readonly taskId: string;
  readonly demand: LoadDemand;
  state: "waiting" | "running";
  joined: number;
  admitted?: number;
  resolve?: (outcome: HostReservationOutcome) => void;
  unlisten?: () => void;
  attached: boolean;
  attaching?: Promise<void>;
  released: boolean;
  childExited: boolean;
};

export type QueueRun = {
  readonly id: string;
  readonly taskId: string;
  readonly demand: LoadDemand;
  readonly state: "waiting" | "running";
  readonly joined?: number;
  readonly admitted?: number;
};

export type LoadHostHost = {
  options: Pick<
    ConstructorParameters<typeof LoadLine>[0],
    "changed" | "closing" | "groupExists" | "moving" | "overridden" | "processes"
  >;
  stopped: () => boolean;
  hasFailure: () => boolean;
  now: () => number;
  wallNow: () => number;
  held: () => Held[];
  commit: (next: Held[], why?: string, keep?: boolean, ending?: LoadEnding) => void;
  landed: () => Promise<void>;
  settle: () => void;
  journal: (entry: Omit<LoadJournalEntry, "at">) => void;
  admit: () => void;
  watch: () => void;
  notify: () => void;
  recover: () => boolean;
  fail: (error: unknown) => void;
  scheduled: () => boolean;
  most: () => number | undefined;
  observation: () =>
    | { value: Extract<ResourceObservation, { status: "sampled" }>; ageMs: number }
    | undefined;
  computeRemaining: (off: boolean) => {
    remaining: LoadDemand | null;
    running: number;
    outside: number | undefined;
  };
  outsideUsed: () => number | undefined;
  levels: () => Map<string, LineLevel>;
  levelOf: (taskId: string) => LineLevel;
  holdings: () => Map<string, number>;
  uncollected: ReadonlySet<string>;
  frontPassing: (id: string) => boolean;
  diskPass: () => { held: (taskId: string) => number | undefined; start: (taskId: string) => void };
  rowsFor: (pid: number) => Promise<ProcessReading[] | null>;
  jobs: () => LoadJobs | undefined;
  groupLives: (held: Held) => boolean;
  peakOf: (held: Held) => LinePeak;
  addEnded: (ended: LineEnded) => void;
  granted: Set<string>;
  verified: Map<string, number>;
  asked: Map<string, number>;
  startTold: Map<string, number>;
  baselines: Map<string, number>;
  setExited: (id: string, count: number) => void;
  journaledExits: Set<string>;
  measuredMemory: Map<string, { residentBytes: number }>;
};

/**
 * Generic, Secrets-unaware host-side admission for processes the host itself spawns
 * (`LoadLine.checkDemand` / `LoadLine.reserveHost`). Keeps waiting and pre-attach
 * reservations in memory only; promotes to a persisted `Held` on `attach(pid)`.
 */
export class LoadHostAdmission {
  readonly reservations = new Map<string, HostReservation>();
  private readonly arrival = new Map<string, number>();
  private nextArrival = 0;

  constructor(private readonly host: LoadHostHost) {}

  allRuns(): readonly QueueRun[] {
    const held = this.host.held();
    return this.reservations.size === 0 ? held : [...held, ...this.reservations.values()];
  }

  changedSafe(): void {
    try {
      this.host.options.changed?.();
    } catch (error) {
      console.warn(`[load-line] a listener failed after a save: ${messageOf(error)}`);
    }
  }

  private reconsiderSafe(): void {
    if (!this.host.stopped() && this.host.recover()) {
      try {
        this.host.admit();
        this.host.settle();
      } catch (error) {
        this.host.fail(error);
      }
    }
    this.changedSafe();
    this.host.notify();
  }

  /** Records first-seen arrival numbers for `Held` runs and prunes departed ids. */
  syncArrivals(list: readonly Held[]): void {
    for (const entry of list) {
      if (!this.arrival.has(entry.id)) this.arrival.set(entry.id, ++this.nextArrival);
    }
    const activeIds = new Set<string>();
    for (const h of list) activeIds.add(h.id);
    for (const id of this.reservations.keys()) activeIds.add(id);
    for (const id of this.arrival.keys()) if (!activeIds.has(id)) this.arrival.delete(id);
  }

  /**
   * Computes waiting-line tie-break positions across `held` and in-memory reservations.
   * Preserves `held`'s exact array order on every change (including `rejoinBehind`) while
   * ordering returning runs ahead of reservations that joined after their kept place.
   */
  waitingOrder(list: readonly Held[]): Map<string, number> {
    const waitingRes: HostReservation[] = [];
    for (const res of this.reservations.values()) {
      if (res.state === "waiting") waitingRes.push(res);
    }
    if (waitingRes.length === 0) return new Map(list.map((h, i) => [h.id, i]));
    const waitingHeld = list.filter((h) => h.state === "waiting");
    const minSuffix = new Array<number>(waitingHeld.length);
    let min = Number.MAX_SAFE_INTEGER;
    for (let i = waitingHeld.length - 1; i >= 0; i--) {
      const entry = waitingHeld[i];
      const a = entry ? (this.arrival.get(entry.id) ?? Number.MAX_SAFE_INTEGER) : min;
      if (a < min) min = a;
      minSuffix[i] = min;
    }
    const positions = new Map<string, number>();
    let i = 0;
    let j = 0;
    let pos = 0;
    while (i < waitingHeld.length && j < waitingRes.length) {
      const h = waitingHeld[i];
      const r = waitingRes[j];
      if (!h || !r) break;
      const rArrival = this.arrival.get(r.id) ?? Number.MAX_SAFE_INTEGER;
      const suffix = minSuffix[i] ?? Number.MAX_SAFE_INTEGER;
      const takeH = (h.joined !== undefined && h.joined < r.joined) || suffix < rArrival;
      if (takeH) {
        positions.set(h.id, pos++);
        i++;
      } else {
        positions.set(r.id, pos++);
        j++;
      }
    }
    while (i < waitingHeld.length) {
      const h = waitingHeld[i++];
      if (h) positions.set(h.id, pos++);
    }
    while (j < waitingRes.length) {
      const r = waitingRes[j++];
      if (r) positions.set(r.id, pos++);
    }
    return positions;
  }

  /** Waiting runs across `held` and host reservations in admission order (`compareInLine`). */
  ordered(levels: Map<string, LineLevel>, holdings: Map<string, number>): QueueRun[] {
    const held = this.host.held();
    const positions = this.waitingOrder(held);
    const waiting: QueueRun[] = [];
    for (const entry of held)
      if (entry.state === "waiting" && !this.host.uncollected.has(entry.id)) waiting.push(entry);
    for (const res of this.reservations.values()) if (res.state === "waiting") waiting.push(res);
    return waiting
      .map((entry) => ({
        entry,
        index: positions.get(entry.id) ?? Number.MAX_SAFE_INTEGER,
        rank: (levels.get(entry.taskId) ?? NORMAL_LEVEL).rank,
        holding: holdings.get(entry.taskId) ?? 0,
      }))
      .sort(compareInLine)
      .map(({ entry }) => entry);
  }

  /** How many waiting runs across `held` and host reservations start ahead of `run`. */
  aheadOf(run: QueueRun, levels: Map<string, LineLevel>, holdings: Map<string, number>): number {
    const held = this.host.held();
    const positions = this.waitingOrder(held);
    const ranked = (entry: QueueRun): InLine => ({
      rank: (levels.get(entry.taskId) ?? this.host.levelOf(entry.taskId)).rank,
      holding: holdings.get(entry.taskId) ?? 0,
      index: positions.get(entry.id) ?? Number.MAX_SAFE_INTEGER,
    });
    const own = ranked(run);
    let count = 0;
    for (const other of held) {
      if (
        other.state === "waiting" &&
        !this.host.uncollected.has(other.id) &&
        compareInLine(ranked(other), own) < 0
      )
        count++;
    }
    for (const other of this.reservations.values()) {
      if (other.state === "waiting" && compareInLine(ranked(other), own) < 0) count++;
    }
    return count;
  }

  /** Fills in the real birth stamp for host-attached holds whose table was unreadable at attach. */
  resolveUnknownStarts(
    list: readonly Held[],
    byPid: ReadonlyMap<number, ProcessReading>,
    predates: (held: Held) => boolean,
  ): Held[] | undefined {
    if (!list.some((held) => held.startedUnknownBefore !== undefined && !predates(held)))
      return undefined;
    let changed = false;
    const next = list.map((held): Held => {
      if (held.startedUnknownBefore === undefined || predates(held)) return held;
      const leader = byPid.get(held.pid);
      if (!leader || !matchesHeldLeader(held, leader)) return held;
      changed = true;
      const { startedUnknownBefore: _unknown, ...rest } = held;
      return {
        ...rest,
        started: leader.started,
        launch: { pid: held.pid, started: leader.started },
      };
    });
    return changed ? next : undefined;
  }

  /** Pure, read-only demand check; never mutates line state, journal, or `holds.json`. */
  checkDemand(taskId: string, demand: LoadDemand): LoadDemandCheck {
    if (this.host.stopped() || this.host.hasFailure())
      return { admit: false, status: "unavailable" };
    if (this.host.options.moving?.().has(taskId)) return { admit: false, status: "moving" };
    if (this.host.options.closing?.().has(taskId)) return { admit: false, status: "unavailable" };
    if (!this.host.scheduled()) return { admit: true, status: "ready" };
    const overridden = this.host.options.overridden?.(taskId) === true;
    const most = this.host.most();
    if (most !== undefined && demand.memoryBytes > most && !overridden)
      return { admit: false, status: "exceeds-computer", maxMemoryBytes: most };
    if (overridden) return { admit: true, status: "ready" };
    const current = this.host.observation();
    if (!current) return { admit: true, status: "readings-unavailable" };
    if (pressureBlocksAdmission(current.value.memory))
      return {
        admit: true,
        status: "pressure",
        pressure: current.value.memory.memoryPressure ?? "warning",
      };
    const { remaining, running } = this.host.computeRemaining(false);
    if (remaining === null) return { admit: true, status: "readings-unavailable" };
    const levels = this.host.levels();
    const level = this.host.levelOf(taskId);
    const holdings = this.host.holdings();
    const myHolding = holdings.get(taskId) ?? 0;
    const order = this.ordered(levels, holdings);
    const positions = this.waitingOrder(this.host.held());
    const own: InLine = { rank: level.rank, holding: myHolding, index: Number.POSITIVE_INFINITY };
    let ahead = 0;
    for (const entry of order) {
      const other: InLine = {
        rank: (levels.get(entry.taskId) ?? NORMAL_LEVEL).rank,
        holding: holdings.get(entry.taskId) ?? 0,
        index: positions.get(entry.id) ?? Number.MAX_SAFE_INTEGER,
      };
      if (compareInLine(other, own) < 0) ahead++;
    }
    const disk = this.host.diskPass();
    if (disk.held(taskId) !== undefined)
      return { admit: true, status: "would-wait", reason: "disk", ahead };
    if (ahead > 0) {
      const front = order.slice(0, ahead).find((entry) => disk.held(entry.taskId) === undefined);
      if (front !== undefined) {
        const canPass =
          this.host.frontPassing(front.id) &&
          running > 0 &&
          demand.cpu <= remaining.cpu &&
          demand.memoryBytes <= remaining.memoryBytes &&
          level.rank === (levels.get(front.taskId) ?? NORMAL_LEVEL).rank &&
          myHolding <= (holdings.get(front.taskId) ?? 0);
        if (canPass) return { admit: true, status: "ready" };
        return { admit: true, status: "would-wait", reason: "line", ahead };
      }
    }
    if (running === 0) return { admit: true, status: "ready" };
    if (demand.cpu <= remaining.cpu && demand.memoryBytes <= remaining.memoryBytes)
      return { admit: true, status: "ready" };
    return {
      admit: true,
      status: "would-wait",
      reason: "capacity",
      ahead: 0,
      free: {
        cpu: Math.max(0, round(remaining.cpu)),
        memoryBytes: Math.max(0, Math.floor(remaining.memoryBytes)),
      },
    };
  }

  /** Reserves host-side capacity in memory until admitted and attached or released. */
  reserve(
    taskId: string,
    demand: LoadDemand,
    signal?: AbortSignal,
  ): Promise<HostReservationOutcome> {
    if (signal?.aborted) return Promise.resolve({ admitted: false, reason: "cancelled" });
    if (this.host.stopped() || this.host.hasFailure())
      return Promise.resolve({ admitted: false, reason: "unavailable" });
    if (this.host.options.moving?.().has(taskId))
      return Promise.resolve({ admitted: false, reason: "moving" });
    if (this.host.options.closing?.().has(taskId))
      return Promise.resolve({ admitted: false, reason: "cancelled" });
    const copy: LoadDemand = { cpu: demand.cpu, memoryBytes: demand.memoryBytes };
    const most = this.host.scheduled() ? this.host.most() : undefined;
    if (
      most !== undefined &&
      copy.memoryBytes > most &&
      this.host.options.overridden?.(taskId) !== true
    ) {
      this.host.journal({
        event: "refuse",
        taskId,
        demand: copy,
        // i18n-exempt: a journal line for reading later, never shown in the window
        why: "it declares more memory than this computer can ever give one run",
      });
      return Promise.resolve({ admitted: false, reason: "exceeds-computer" });
    }
    return new Promise<HostReservationOutcome>((resolve) => {
      const res: HostReservation = {
        id: randomUUID(),
        taskId,
        demand: copy,
        state: "waiting",
        joined: this.host.wallNow(),
        resolve,
        attached: false,
        released: false,
        childExited: false,
      };
      this.reservations.set(res.id, res);
      this.arrival.set(res.id, ++this.nextArrival);
      const level = this.host.levelOf(taskId);
      this.host.journal({
        event: "wait",
        taskId,
        hold: res.id,
        demand: copy,
        ...levelFacts(level),
        ahead: this.aheadOf(res, this.host.levels(), this.host.holdings()),
      });
      if (signal) {
        const onAbort = (): void => {
          if (res.state !== "waiting" || res.released) return;
          this.settleWaiting(
            res,
            { admitted: false, reason: "cancelled" },
            CANCELLED_WHY,
            "cancelled",
          );
          this.reconsiderSafe();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        res.unlisten = () => signal.removeEventListener("abort", onAbort);
      }
      try {
        this.host.admit();
        this.host.settle();
      } catch (error) {
        this.host.fail(error);
        if (this.reservations.has(res.id) && res.state === "waiting") {
          this.settleWaiting(
            res,
            { admitted: false, reason: "unavailable" },
            messageOf(error),
            "left",
          );
        }
      }
      this.host.watch();
      this.changedSafe();
      this.host.notify();
    });
  }

  /** Evicts waiting host reservations exceeding `most` unless overridden. */
  evictExceeding(most: number, overridden: (taskId: string) => boolean): boolean {
    let changed = false;
    for (const res of [...this.reservations.values()]) {
      if (res.state !== "waiting" || res.demand.memoryBytes <= most || overridden(res.taskId))
        continue;
      this.settleWaiting(
        res,
        { admitted: false, reason: "exceeds-computer" },
        // i18n-exempt: a journal line for reading later, never shown in the window
        "it declares more memory than this computer can ever give one run",
        "refused",
      );
      changed = true;
    }
    return changed;
  }

  /** Evicts waiting host reservations whose task is closing or moving. */
  evictLeaving(
    closes: Pick<ReadonlySet<string>, "has"> | undefined,
    moves: ReadonlySet<string> | undefined,
  ): boolean {
    let changed = false;
    for (const res of [...this.reservations.values()]) {
      if (res.state !== "waiting") continue;
      if (closes?.has(res.taskId)) {
        this.settleWaiting(
          res,
          { admitted: false, reason: "cancelled" },
          // i18n-exempt: a journal line for reading later, never shown in the window
          "its task closed or is closing",
          "left",
        );
        changed = true;
      } else if (moves?.has(res.taskId)) {
        this.settleWaiting(
          res,
          { admitted: false, reason: "moving" },
          // i18n-exempt: a journal line for reading later, never shown in the window
          "its task is moving to another computer",
          "left",
        );
        changed = true;
      }
    }
    return changed;
  }

  /** Marks host reservations admitted in this pass as running and returns them to resolve. */
  markAdmitted(startedHost: ReadonlyMap<string, number>): HostReservation[] {
    const admittedHosts: HostReservation[] = [];
    for (const [id, admitted] of startedHost) {
      const res = this.reservations.get(id);
      if (res?.state !== "waiting") continue;
      res.state = "running";
      res.admitted = admitted;
      res.unlisten?.();
      res.unlisten = undefined;
      admittedHosts.push(res);
    }
    return admittedHosts;
  }

  /** Resolves previously marked admitted host reservations after state & front updates land. */
  resolveAdmitted(admittedHosts: readonly HostReservation[]): void {
    for (const res of admittedHosts) {
      const resolve = res.resolve;
      res.resolve = undefined;
      resolve?.({ admitted: true, admission: this.createAdmission(res) });
    }
  }

  /** Cancels a task's waiting or unattached running host reservation (`LoadRunCalls.cancel`). */
  cancel(taskId: string, hold: string): LoadCancel | undefined {
    const res = this.reservations.get(hold);
    if (!res || res.taskId !== taskId) return undefined;
    if (res.state === "waiting") {
      this.settleWaiting(res, { admitted: false, reason: "cancelled" }, CANCELLED_WHY, "cancelled");
      this.reconsiderSafe();
      return { id: hold, state: "waiting", signal: "none" };
    }
    if (!res.attached) {
      this.dropReservation(res, CANCELLED_WHY, "cancelled");
      this.reconsiderSafe();
      return { id: hold, state: "running", signal: "none" };
    }
    return undefined;
  }

  /** Waits for an in-flight `attach(pid)` so a cancel right after spawn finds the persisted `Held`. */
  async awaitAttach(taskId: string, hold: string): Promise<void> {
    const res = this.reservations.get(hold);
    if (!res || res.taskId !== taskId || !res.attaching) return;
    await res.attaching.catch(() => {});
  }

  /** Settles every waiting reservation as unavailable when the line disposes. */
  dispose(): void {
    for (const res of [...this.reservations.values()]) {
      if (res.state === "waiting") {
        this.settleWaiting(
          res,
          { admitted: false, reason: "unavailable" },
          // i18n-exempt: a journal line for reading later, never shown in the window
          "the computer's load line closed",
          "left",
        );
      } else {
        res.unlisten?.();
        res.unlisten = undefined;
        this.reservations.delete(res.id);
        this.arrival.delete(res.id);
      }
    }
  }

  private settleWaiting(
    res: HostReservation,
    outcome: HostReservationOutcome,
    why: string,
    ending: LoadEnding,
  ): void {
    res.unlisten?.();
    res.unlisten = undefined;
    res.released = true;
    this.reservations.delete(res.id);
    this.arrival.delete(res.id);
    this.host.journal({
      event: "release",
      taskId: res.taskId,
      hold: res.id,
      demand: res.demand,
      // i18n-exempt: a journal line for reading later, never shown in the window
      why: `it left the line: ${why}`,
    });
    this.host.addEnded(lineEndedOf(res, ending, false, {}, this.host.wallNow()));
    const resolve = res.resolve;
    res.resolve = undefined;
    resolve?.(outcome);
  }

  private dropReservation(res: HostReservation, why: string, ending: LoadEnding): void {
    if (!this.reservations.has(res.id)) return;
    res.unlisten?.();
    res.unlisten = undefined;
    res.released = true;
    this.reservations.delete(res.id);
    this.arrival.delete(res.id);
    this.host.journal({
      event: "release",
      taskId: res.taskId,
      hold: res.id,
      demand: res.demand,
      why,
    });
    this.host.addEnded(lineEndedOf(res, ending, ending === "released", {}, this.host.wallNow()));
  }

  private createAdmission(res: HostReservation): HostAdmission {
    return {
      id: res.id,
      attach: (pid) => this.attach(res, pid),
      exited: () => this.childExited(res),
      release: (why, ending = "left") => {
        if (res.attached || res.released) return;
        this.dropReservation(res, why, ending);
        this.reconsiderSafe();
      },
      cancelled: () => res.released,
    };
  }

  private attach(res: HostReservation, pid: number): Promise<void> {
    if (res.attached) return res.attaching ?? Promise.resolve();
    if (res.released) {
      if (res.childExited) return Promise.resolve();
      return Promise.reject(
        new Error(
          `Host reservation ${res.id} was cancelled or released before attach(${pid}); stop the process.`,
        ),
      );
    }
    res.attached = true;
    const work = this.runAttach(res, pid).finally(() => {
      if (res.attaching === work) res.attaching = undefined;
    });
    res.attaching = work;
    return work;
  }

  private async runAttach(res: HostReservation, pid: number): Promise<void> {
    if (!Number.isSafeInteger(pid) || pid <= 0 || neverATasks(pid)) {
      this.dropReservation(
        res,
        // i18n-exempt: a journal line for reading later, never shown in the window
        "attached process had no valid pid",
        "left",
      );
      this.reconsiderSafe();
      return;
    }
    const jobs = this.host.jobs();
    let started: string | undefined;
    let startedUnknownBefore: number | undefined;
    let exitedWithDescendants: number | undefined;
    if (jobs) {
      // On Windows, attach to a job synchronously before any await so descendants inherit it.
      started = jobs.lead(pid);
      let knownEnded = res.childExited;
      if (!started) {
        const rows = await this.host.rowsFor(pid);
        const row = rows?.find((r) => r.pid === pid);
        if (row && !row.exited) started = jobs.lead(pid, row.started);
        else if (rows !== null) knownEnded = true;
      }
      if (!started) {
        knownEnded = knownEnded || res.childExited;
        this.dropReservation(
          res,
          knownEnded
            ? GROUP_ENDED_WHY
            : // i18n-exempt: a journal line for reading later, never shown in the window
              "attached process could not join a Windows job",
          knownEnded ? "released" : "left",
        );
        this.reconsiderSafe();
        if (knownEnded) return;
        throw new Error(
          `Process ${pid} could not be attached to a Windows job and may still be running; stop the process.`,
        );
      }
    } else {
      const rows = await this.host.rowsFor(pid);
      if (rows !== null) {
        const row = rows.find((r) => r.pid === pid);
        const living = rows.filter((r) => r.group === pid && !r.exited);
        if (row && row.group === pid) {
          if (row.exited && living.length === 0) {
            this.dropReservation(res, GROUP_ENDED_WHY, "released");
            this.reconsiderSafe();
            return;
          }
          started = row.started;
          if (row.exited && living.length > 0) exitedWithDescendants = living.length;
        } else if (row && (!row.exited || living.length === 0)) {
          this.dropReservation(
            res,
            // i18n-exempt: a journal line for reading later, never shown in the window
            "attached process does not lead its own process group",
            "left",
          );
          this.reconsiderSafe();
          throw new Error(
            `Process ${pid} does not lead its own process group (group ${row.group}); spawn it detached before attaching.`,
          );
        } else if (living.length > 0) {
          started = `exited:${this.host.wallNow()}`;
          exitedWithDescendants = living.length;
        } else {
          this.dropReservation(res, GROUP_ENDED_WHY, "released");
          this.reconsiderSafe();
          return;
        }
      } else {
        if (!(this.host.options.groupExists ?? loadGroupExists)(pid)) {
          const knownEnded = res.childExited;
          this.dropReservation(
            res,
            knownEnded
              ? GROUP_ENDED_WHY
              : // i18n-exempt: a journal line for reading later, never shown in the window
                "attached process has no readable process group",
            knownEnded ? "released" : "left",
          );
          this.reconsiderSafe();
          if (knownEnded) return;
          throw new Error(
            `Process ${pid} has no process group ${pid} while the process table is unreadable and may still be running; stop the process.`,
          );
        }
        started = UNKNOWN_HOST_START;
        startedUnknownBefore = this.host.wallNow();
      }
    }
    if (this.host.stopped()) {
      this.reservations.delete(res.id);
      this.arrival.delete(res.id);
      this.host.notify();
      return;
    }
    const now = this.host.now();
    const outside = this.host.outsideUsed();
    const held: Held = {
      id: res.id,
      taskId: res.taskId,
      demand: res.demand,
      pid,
      started,
      state: "running",
      launch: { pid, started },
      joined: res.joined,
      admitted: res.admitted ?? this.host.wallNow(),
      owned: true,
      ...(startedUnknownBefore === undefined ? {} : { startedUnknownBefore }),
      ...(res.childExited || exitedWithDescendants !== undefined ? { over: true as const } : {}),
    };
    this.reservations.delete(res.id);
    this.host.granted.add(held.id);
    this.host.verified.set(held.id, now);
    this.host.asked.set(held.id, now);
    this.host.startTold.set(held.id, this.host.wallNow());
    if (outside !== undefined) this.host.baselines.set(held.id, outside);
    this.host.commit([...this.host.held(), held]);
    try {
      await this.host.landed();
    } catch (error) {
      // Keep the running program counted in memory so recovery persists it once the store works again.
      this.host.fail(error);
    }
    if (exitedWithDescendants !== undefined) {
      this.host.setExited(held.id, exitedWithDescendants);
      if (!this.host.journaledExits.has(held.id)) {
        this.host.journaledExits.add(held.id);
        this.host.journal({
          event: "exited",
          taskId: held.taskId,
          hold: held.id,
          demand: held.demand,
          residentBytes: 0,
          ...this.host.peakOf(held),
          why: EXITED_WHY,
        });
      }
      this.reconsiderSafe();
    }
    this.host.watch();
    if (res.childExited) void this.reobserveAfterExit(held.id);
  }

  private childExited(res: HostReservation): void {
    res.childExited = true;
    if (this.reservations.has(res.id)) {
      if (!res.attached) {
        this.dropReservation(res, GROUP_ENDED_WHY, "released");
        this.reconsiderSafe();
      }
      return;
    }
    if (this.host.held().some((h) => h.id === res.id)) void this.reobserveAfterExit(res.id);
  }

  private async reobserveAfterExit(id: string): Promise<void> {
    if (this.host.stopped() || !this.host.recover()) return;
    if (!this.host.held().some((h) => h.id === id)) return;
    const rows = await (this.host.options.processes ?? readProcesses)();
    if (this.host.stopped() || !this.host.recover()) return;
    const current = this.host.held().find((h) => h.id === id);
    if (!current) return;
    try {
      if (rows !== null) {
        const living = rows.filter((row) => row.group === current.pid && !row.exited);
        const leader = rows.find((row) => row.pid === current.pid);
        const sameLeader =
          !leader || leader.group !== current.pid || matchesHeldLeader(current, leader);
        if (living.length === 0 || !sameLeader) {
          this.host.commit(this.host.held().filter((h) => h.id !== id));
          this.host.admit();
          this.host.settle();
          this.host.notify();
          return;
        }
        this.host.setExited(id, living.length);
        const resolvedStart =
          current.startedUnknownBefore !== undefined && leader && matchesHeldLeader(current, leader)
            ? leader.started
            : undefined;
        if (!current.over || resolvedStart !== undefined)
          this.host.commit(
            this.host.held().map((h) => {
              if (h.id !== id) return h;
              if (resolvedStart !== undefined) {
                const { startedUnknownBefore: _unknown, ...rest } = h;
                return {
                  ...rest,
                  started: resolvedStart,
                  launch: { pid: h.pid, started: resolvedStart },
                  over: true as const,
                };
              }
              return { ...h, over: true as const };
            }),
          );
        if (!this.host.journaledExits.has(id)) {
          this.host.journaledExits.add(id);
          this.host.journal({
            event: "exited",
            taskId: current.taskId,
            hold: current.id,
            demand: current.demand,
            residentBytes: this.host.measuredMemory.get(id)?.residentBytes ?? 0,
            ...this.host.peakOf(current),
            why: EXITED_WHY,
          });
        }
        this.host.admit();
        this.host.settle();
        this.host.notify();
      } else if (!this.host.groupLives(current)) {
        this.host.commit(this.host.held().filter((h) => h.id !== id));
        this.host.admit();
        this.host.settle();
        this.host.notify();
      }
    } catch (error) {
      this.host.fail(error);
    }
  }
}
