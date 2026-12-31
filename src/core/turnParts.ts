import { setImmediate as scheduleImmediate, setTimeout as scheduleTimer } from "node:timers";

/**
 * Work that may rest between its parts, so a long answer never holds the
 * main thread for the whole of it: each `yield` is a place it can stop. The
 * same parts run either at once, for a reader that cannot wait, or over the
 * main thread's turns, and return the same value.
 */
export type Parts<T> = Generator<void, T, void>;

/**
 * How long the parts work before the turn is given back, in milliseconds.
 * Counted in time, not parts: one part costs a hundred times another. A turn
 * ends at the first rest past it, so it holds this long plus one part.
 */
export const TURN_SLICE_MS = 8;

/** How many times a read is taken over turns before it is taken at once (`atOneMoment`). */
const MOMENT_READS = 3;

export type TurnOptions = {
  sliceMs?: number;
  /** Runs what comes next on a later turn of the main thread; shares the macrotask turn queue by default. */
  nextTurn?: (run: () => void) => unknown;
  /** Runs one turn's parts, such as inside a timed step (docs/freeze-recorder.md). */
  turn?: <R>(run: () => R) => R;
};

type QueuedTurn = {
  sliceMs: number;
  step: (turnStart: number) => boolean;
};

// One shared queue and turn clock across all default `inTurns` calls so N
// concurrent readers share one macrotask turn budget and yield through a timer,
// letting due timers and heartbeats run instead of draining every reader in one
// `processImmediate` batch.
const sharedQueue: QueuedTurn[] = [];
let flushScheduled = false;
let turnStartedAt: number | undefined;
let resetScheduled = false;

function scheduleTurnReset(): void {
  if (resetScheduled) return;
  resetScheduled = true;
  const handle = scheduleImmediate(() => {
    resetScheduled = false;
    turnStartedAt = undefined;
  });
  handle.unref?.();
}

function currentTurnStart(now: number): number {
  if (turnStartedAt === undefined || now < turnStartedAt) {
    turnStartedAt = now;
    scheduleTurnReset();
  }
  return turnStartedAt;
}

function scheduleFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  scheduleTimer(flushSharedQueue, 0);
}

function flushSharedQueue(): void {
  flushScheduled = false;
  const start = performance.now();
  turnStartedAt = start;
  scheduleTurnReset();
  let ranAny = false;
  while (sharedQueue.length > 0) {
    const next = sharedQueue[0]!;
    if (ranAny && performance.now() - start >= next.sliceMs) break;
    sharedQueue.shift();
    ranAny = true;
    const done = next.step(start);
    if (!done) sharedQueue.push(next);
    if (performance.now() - start >= next.sliceMs) break;
  }
  if (sharedQueue.length > 0) scheduleFlush();
}

/** Every part now, on this turn. */
export function atOnce<T>(parts: Parts<T>): T {
  for (;;) {
    const part = parts.next();
    if (part.done) return part.value;
  }
}

/** The parts over as many turns as they need, giving the turn back after every `sliceMs` of work. */
export async function inTurns<T>(
  parts: Parts<T>,
  { sliceMs = TURN_SLICE_MS, nextTurn, turn = (run) => run() }: TurnOptions = {},
): Promise<T> {
  if (nextTurn) {
    const slice = (): IteratorResult<void, T> => {
      const since = performance.now();
      let part = parts.next();
      while (!part.done && performance.now() - since < sliceMs) part = parts.next();
      return part;
    };
    for (;;) {
      const part = turn(slice);
      if (part.done) return part.value;
      await new Promise<void>((resolve) => nextTurn(resolve));
    }
  }
  return new Promise<T>((resolve, reject) => {
    const job: QueuedTurn = {
      sliceMs,
      step: (turnStart) => {
        try {
          const part = turn(() => {
            let next = parts.next();
            while (!next.done && performance.now() - turnStart < sliceMs) next = parts.next();
            return next;
          });
          if (!part.done) return false;
          resolve(part.value);
          return true;
        } catch (error) {
          reject(error);
          return true;
        }
      },
    };
    if (sharedQueue.length === 0 && !flushScheduled) {
      const now = performance.now();
      const start = currentTurnStart(now);
      if (now - start < sliceMs) {
        if (job.step(start)) return;
      }
    }
    sharedQueue.push(job);
    scheduleFlush();
  });
}

/**
 * A read over turns that answers what its record holds at one moment. What
 * the record holds may change at a rest, which would leave the answer part
 * from before the change and part from after, so the read is taken again when
 * `moment`, a mark that moves with every such change, moved meanwhile. While
 * it keeps moving, the last read is taken at once.
 */
export async function atOneMoment<T>(
  read: () => Parts<T>,
  moment: () => string | number,
  turns: TurnOptions = {},
): Promise<T> {
  for (let reads = 0; reads < MOMENT_READS; reads += 1) {
    const before = moment();
    const answer = await inTurns(read(), turns);
    if (moment() === before) return answer;
  }
  const { turn = (run) => run() } = turns;
  return turn(() => atOnce(read()));
}
