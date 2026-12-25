import type { ManagedPolicy } from "@shared/managedPolicy";
import { ReadRound, windowReads } from "../plugins/reads/oneTime";

/**
 * The window's one way to follow the first mate's computer's policy
 * (docs/managed-policy.md, "In Settings"): read now, on every push, and each
 * time the link comes back, since a change missed while it was down is never
 * pushed again (docs/view.md, "A drop"). An answer can land after a push, or
 * after the answer to a later ask (docs/connection.md, "Pacing and
 * liveness"), so nothing older than what was last heard is told. A read that
 * fails leaves what was last heard; `unread` runs only while nothing was.
 */
export function followPolicy(
  heard: (policy: ManagedPolicy) => void,
  unread: () => void = () => {},
): () => void {
  let live = true;
  let moments = 0;
  // The moment of the push, or of the ask, that brought what was last heard; 0 before any.
  let newest = 0;
  const hear = (policy: ManagedPolicy, moment: number) => {
    if (!live || moment < newest) return;
    newest = moment;
    heard(policy);
  };
  const read = (round = new ReadRound()): Promise<void> => {
    const asked = ++moments;
    return round
      .ask("inf:policy:get", [], () => window.infinitary.policy.get())
      .then(
        (policy) => hear(policy, asked),
        () => {
          if (live && newest === 0) unread();
        },
      );
  };
  const offPushes = window.infinitary.policy.onChange((policy) => hear(policy, ++moments));
  const offReturns = windowReads.follow(read);
  void read();
  return () => {
    live = false;
    offPushes();
    offReturns();
  };
}
