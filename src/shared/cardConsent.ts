import type { Card } from "./cards.ts";

/** Task-level consent flags stored outside the card's own actions and attachment. */
export type CardConsentFlags = {
  allows?: boolean;
  validationDecision?: boolean;
};

/**
 * Host operations whose cards ask for the captain's consent: Secrets approval
 * or storage, plugin installation, project/fork setup, and event-screen opt-in.
 */
export const CONSENT_HOST_OPS = [
  "secrets-decision",
  "secrets-keep",
  "secrets-bring",
  "add-plugin",
  "decline-plugin",
  "add-project",
  "decline-project",
  "apply-project-change",
  "decline-project-change",
  "turn-on-event-screen",
] as const;

const CONSENT_HOST_OP_SET: ReadonlySet<string> = new Set(CONSENT_HOST_OPS);

/**
 * Pure typed classification of whether a card asks for the captain's consent.
 * Reads only typed flags, attachment kind/handoff, and action effects; never
 * inspects card titles, bodies, or action labels.
 */
export function isConsentCard(
  card: Pick<Card, "actions" | "attachment">,
  flags?: CardConsentFlags,
): boolean {
  if (flags?.allows || flags?.validationDecision) return true;
  if (card.attachment?.kind === "browser" && card.attachment.handoff) return true;
  for (const action of card.actions) {
    const effect = action.effect;
    if (!effect) continue;
    if (effect.kind === "request_write") return true;
    if (effect.kind === "open" && effect.target === "browser") return true;
    if (effect.kind === "host" && CONSENT_HOST_OP_SET.has(effect.op)) return true;
  }
  return false;
}
