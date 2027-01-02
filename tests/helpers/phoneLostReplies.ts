type Loss = "after" | "before" | number;

/** Each request that sets something about models. */
const MODEL_CHANGE =
  /^inf:(models:.*:(set|reset)|settings:(cost-limit|crew-actions|routing|firstmate-model):set)$/;

/**
 * The one answer a journey has the connection lose, and how often each models setting was asked for, so the journey
 * sees that a change whose answer was lost is never sent again.
 */
export function phoneLostReplies() {
  // "after": the computer takes the request, then the connection drops before its answer; "before": the connection
  // drops first, so it never takes it (INF-2553); a number: it takes it and holds the answer that many ms
  // (INF-7418's stall). It is the next message's answer, or that of the next request on the channel a journey names.
  let next: Loss | undefined;
  let on = "inf:converse";
  const asked: Record<string, number> = {};
  return {
    asked,
    lose(said: string): void {
      const ask: { before?: boolean; holdMs?: number; channel?: string } = JSON.parse(said || "{}");
      on = ask.channel ?? "inf:converse";
      next = ask.holdMs ?? (ask.before ? "before" : "after");
    },
    heard(channel: string): void {
      if (MODEL_CHANGE.test(channel)) asked[channel] = (asked[channel] ?? 0) + 1;
    },
    /** Drops the connection before the computer takes this request, where that was asked for. */
    async dropBefore(channel: string, drop: () => Promise<void>): Promise<void> {
      if (next !== "before" || channel !== on) return;
      next = undefined;
      await drop();
      throw new Error("The connection dropped before the computer took the message");
    },
    /** Drops the connection, or holds the answer, once the computer took this request. */
    async dropAfter(channel: string, drop: () => Promise<void>): Promise<void> {
      if (channel !== on || next === undefined || next === "before") return;
      const loss = next;
      next = undefined;
      if (loss === "after") await drop();
      else await new Promise((resolve) => setTimeout(resolve, loss));
    },
  };
}
