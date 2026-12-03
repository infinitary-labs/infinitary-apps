/** Runs each piece of work after the one before it settles, whether that one succeeded or failed. */
export function createQueue(): <T>(work: () => Promise<T>) => Promise<T> {
  let tail = Promise.resolve();
  return (work) => {
    const result = tail.then(work);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

/**
 * The Decisions writes: the key and the pick Turn on Jev sends. They share
 * nothing with an account's credentials, so they keep their own order and are
 * never held by a sign-in on the Settings queue.
 */
export const DECISION_CHANNELS: ReadonlySet<string> = new Set([
  "inf:decisions:key:set",
  "inf:decisions:key:remove",
  "inf:decisions:use:set",
  "inf:settings:decisions:set",
]);
