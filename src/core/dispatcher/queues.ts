import { AsyncLocalStorage } from "node:async_hooks";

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

/** The channels that finish only when a person finishes a sign-in step, a saved reset's included. */
export const SIGN_IN_CHANNELS: ReadonlySet<string> = new Set([
  "inf:accounts:add",
  "inf:accounts:sign-in",
  "inf:accounts:use-saved-reset",
  "inf:accounts:use-saved-resets",
  "inf:integrations:sign-in",
  "inf:forges:sign-in",
  "inf:forges:sign-in-key",
  "inf:forges:sign-in-browser",
  "inf:forges:sign-in-cli",
]);

/** The removals that must not be overtaken by a sign-in still writing the credential they remove. */
export const SIGN_IN_ENDS: ReadonlySet<string> = new Set([
  "inf:accounts:remove",
  "inf:forges:sign-out",
  "inf:integrations:remove",
]);

/**
 * Where the Scheduler's words of a change go: each change runs in a slot of
 * its own, and `say` fills the slot of the change it is called under, so a
 * change on another queue never clears or overwrites it.
 */
export function createTrailSlots() {
  const slots = new AsyncLocalStorage<{ said?: string }>();
  return {
    automation: {
      within: <T>(slot: { said?: string }, work: () => Promise<T>) => slots.run(slot, work),
    },
    say: (text: string) => {
      const slot = slots.getStore();
      if (slot) slot.said = text;
    },
  };
}
