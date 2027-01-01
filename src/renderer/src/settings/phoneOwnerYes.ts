/**
 * The owner's yes a phone asks before it changes a sign-in (docs/ios.md,
 * "Subscriptions from the phone"). A request to add, renew or remove one is
 * held here, and `afterYes` is the one place it leaves from: its own yes, once.
 */

export type OwnerRequest = { channel: string; args: unknown[] };

/** What a request to add, renew or remove would do, held until its owner says yes to it. */
export type Pending = {
  id: string;
  reason: string;
  request: OwnerRequest;
  does: "start" | "remove";
  /**
   * The field of the request's first argument that the app fills with what
   * was typed, which never enters the script.
   */
  typed?: string;
};

export type OwnerAnswer = { id: string; answer: "yes" | "no" | "no-lock" };

export type OwnerEffect =
  /** `typed`: the yes is also for the words the app holds, which go with it or nowhere. */
  | { do: "confirm"; id: string; reason: string; typed?: true }
  | ({ do: "send"; id: string; typed?: string } & OwnerRequest);

export function ask<S extends object>(
  state: S,
  pending: Pending,
  effects: { push: (effect: OwnerEffect) => unknown },
): S & { pending: Pending } {
  const { id, reason, typed } = pending;
  effects.push({ do: "confirm", id, reason, ...(typed ? { typed: true as const } : {}) });
  return { ...state, pending };
}

/** The answer to the pending ask: its request leaves on a yes alone. Null for an answer to another ask. */
export function afterYes(
  pending: Pending | undefined,
  { id, answer }: OwnerAnswer,
  effects: { push: (effect: OwnerEffect) => unknown },
): OwnerAnswer["answer"] | null {
  if (!pending || pending.id !== id) return null;
  if (answer === "yes")
    effects.push({
      do: "send",
      id,
      ...pending.request,
      ...(pending.typed ? { typed: pending.typed } : {}),
    });
  return answer;
}
