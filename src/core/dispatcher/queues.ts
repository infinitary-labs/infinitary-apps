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

/** The channels that finish only when a person finishes a sign-in step. */
export const SIGN_IN_CHANNELS: ReadonlySet<string> = new Set([
  "inf:accounts:add",
  "inf:accounts:sign-in",
  "inf:integrations:sign-in",
  "inf:forges:sign-in",
  "inf:forges:sign-in-key",
  "inf:forges:sign-in-browser",
  "inf:forges:sign-in-cli",
]);
