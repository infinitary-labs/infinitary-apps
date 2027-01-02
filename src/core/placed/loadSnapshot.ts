import { type LoadDemand, type LoadRun, type LoadSnapshot, NORMAL_PRIORITY } from "@shared/load";
import type { ResourceObservation } from "@shared/resources";
import type { HostReservation, QueueRun } from "./loadHostAdmission";
import { type LineLevel, levelFacts, lineLevel } from "./loadOrder";
import type { Held } from "./loadRunCalls";
import { pressureBlocksAdmission } from "./resourceCapacity";

const NORMAL_LEVEL = lineLevel(NORMAL_PRIORITY, false);

export type LoadSnapshotInput = {
  wall: number;
  listed: readonly Held[];
  reservations: Iterable<HostReservation>;
  unavailable: LoadDemand | null;
  memory: Extract<ResourceObservation, { status: "sampled" }>["memory"] | undefined;
  levels: ReadonlyMap<string, LineLevel>;
  order: readonly QueueRun[];
  aheadOfUncollected: (held: Held) => number;
  exited: ReadonlyMap<string, number>;
  uncollected: ReadonlySet<string>;
  diskHeld: ReadonlyMap<string, number>;
  room: { id: string; free: LoadDemand } | undefined;
  spare: LoadDemand | undefined;
  stretchesOf: (held: Held) => Partial<LoadRun>;
  crew?: LoadSnapshot["crew"];
  captureStops?: LoadSnapshot["captureStops"];
  privacyWaits?: LoadSnapshot["privacyWaits"];
  scheduled: boolean;
};

/** Builds a `LoadSnapshot` from the line's current holds, reservations and reading facts. */
export function buildLoadSnapshot(s: LoadSnapshotInput): LoadSnapshot {
  // A wall clock set back reads as no wait yet, never a negative one.
  const elapsed = (at: number) => Math.max(0, Math.floor(s.wall - at));
  const age = (run: QueueRun) => (run.joined === undefined ? {} : { ageMs: elapsed(run.joined) });
  const place = new Map(s.order.map((run, index) => [run.id, index]));
  const level = (run: QueueRun) => levelFacts(s.levels.get(run.taskId) ?? NORMAL_LEVEL);
  const container = (held: Held) => (held.container ? { container: true as const } : {});
  const diskOf = (run: QueueRun) => {
    const free = s.diskHeld.get(run.id);
    return free === undefined ? {} : { diskFreeBytes: free };
  };
  const waitingRun = (run: QueueRun, extra: Partial<LoadRun> = {}): LoadRun => {
    const ahead = place.get(run.id) ?? 0;
    const reason =
      s.memory && pressureBlocksAdmission(s.memory)
        ? "pressure"
        : s.unavailable === null
          ? "unavailable"
          : ahead > 0
            ? "line"
            : "capacity";
    return {
      id: run.id,
      taskId: run.taskId,
      demand: run.demand,
      ...extra,
      state: run.state,
      ahead,
      ...level(run),
      reason,
      ...(reason === "capacity" && s.room?.id === run.id ? { free: s.room.free } : {}),
      ...diskOf(run),
      ...age(run),
    };
  };
  return {
    runs: [
      ...s.listed.map((held): LoadRun => {
        if (held.state === "running") {
          const left = s.exited.get(held.id);
          return {
            id: held.id,
            taskId: held.taskId,
            demand: held.demand,
            ...container(held),
            state: held.state,
            ahead: 0,
            ...level(held),
            ...age(held),
            ...(held.admitted === undefined ? {} : { runningMs: elapsed(held.admitted) }),
            ...s.stretchesOf(held),
            ...(left ? { processesLeft: left } : {}),
          };
        }
        // Not in line until its wrapper asks again, so no run behind it counts it.
        if (s.uncollected.has(held.id))
          return {
            id: held.id,
            taskId: held.taskId,
            demand: held.demand,
            ...container(held),
            state: held.state,
            ahead: s.aheadOfUncollected(held),
            ...level(held),
            reason: "unavailable",
            ...age(held),
          };
        return waitingRun(held, container(held));
      }),
      ...[...s.reservations].map((res): LoadRun => {
        if (res.state === "running")
          return {
            id: res.id,
            taskId: res.taskId,
            demand: res.demand,
            state: res.state,
            ahead: 0,
            ...level(res),
            ...age(res),
            ...(res.admitted === undefined ? {} : { runningMs: elapsed(res.admitted) }),
          };
        return waitingRun(res);
      }),
    ],
    ...(s.crew ? { crew: s.crew } : {}),
    ...(s.captureStops?.length ? { captureStops: s.captureStops } : {}),
    ...(s.privacyWaits?.length ? { privacyWaits: s.privacyWaits } : {}),
    ...(s.scheduled ? {} : { scheduler: "off" as const }),
    // The last pass's figure outlives its reading, which `capacity` judges now.
    ...(s.spare && s.unavailable && s.scheduled ? { room: { ...s.spare } } : {}),
  };
}
