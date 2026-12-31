import { REFUSAL_REASON } from "./fetchQuota";

/**
 * The reasons a read never joins one in flight: a person's Retry (`demand`,
 * the only one that may ask for access), a changed login, whose reading must
 * be taken under the new login, and a refusal's read, since the one in flight
 * may have been answered from the ask interval's cache before the refusal.
 */
export const forcesRead = (reason: string): boolean =>
  reason === "demand" || reason === "account-changed" || reason.startsWith(REFUSAL_REASON);

/**
 * One allowance read at a time, on the home and on a computer that runs work:
 * a read whose reason `forcesRead` waits out the one in flight and then reads
 * itself, once per reason; every other caller gets the newest read queued, or
 * the one in flight.
 */
export function chainedReads<T>(
  read: (reason: string) => Promise<T>,
): (reason: string) => Promise<T> {
  let flight: { reason: string; done: Promise<T> } | undefined;
  const queued = new Map<string, Promise<T>>();
  const run = (reason: string): Promise<T> => {
    if (flight) {
      if (!forcesRead(reason) || flight.reason === reason)
        return [...queued.values()].at(-1) ?? flight.done;
      let next = queued.get(reason);
      if (!next) {
        next = flight.done.then(() => {
          queued.delete(reason);
          return run(reason);
        });
        queued.set(reason, next);
      }
      return next;
    }
    const done = read(reason).finally(() => {
      flight = undefined;
    });
    flight = { reason, done };
    return done;
  };
  return run;
}
