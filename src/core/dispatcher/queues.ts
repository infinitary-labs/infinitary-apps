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
 * Every write to the Decisions settings: a model's key and its removal, a
 * use's switch, and the pick. Each one belongs here, so they keep their order
 * among themselves; they share nothing with an account's credentials, so a
 * sign-in on the Settings queue never holds them.
 */
export const DECISION_CHANNELS: ReadonlySet<string> = new Set([
  "inf:decisions:key:set",
  "inf:decisions:key:remove",
  "inf:decisions:use:set",
  "inf:settings:decisions:set",
]);
