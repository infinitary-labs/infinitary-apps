import type { IntegrationActionSpec } from "../integrations/binding";
import { type ActionCover, modeKeepOf, type OutsideCaller, onlyAnswers } from "./outsideYeses";

/**
 * Whether a direction the person confirmed may be the yes of an integration
 * call that names it (primitives/cards-and-consent.md, "What a yes covers"):
 * the facts the app checks before a decision model reads anything, and again
 * once it answered. This file decides them alone; the integrations service
 * gathers them (`../integrations/directionPass.ts`), and a model then says
 * whether the direction's words cover the call
 * (`../integrations/directionYes.ts`).
 */

/** What is known of an email a call would send. */
export type EmailStanding = {
  /**
   * Why no direction may send it: an address neither answered nor in the
   * direction's words, or addresses that cannot be read from the call; an
   * automatic sender or a mailing list; or an answered email the app could
   * not read.
   */
  problem?: "recipient" | "automatic" | "unread";
  /** How many more emails the direction may send today. */
  left: number;
};

export type DirectionFacts = {
  /** The named direction is one the caller works under and stands as the person's yes (`standsAsYes`). */
  stands: boolean;
  /** The person said Not now to this action on this connection in the caller's task. */
  declined: boolean;
  /** The call deletes something, or the app cannot tell that it does not. */
  removes: boolean;
  /** The call sends an email. */
  email?: EmailStanding;
};

/** Why a named direction lets nothing run; the call then asks as it would have with none named. */
export type DirectionBar =
  | "reader"
  | "panel"
  | "mode"
  | "answers"
  | "declined"
  | "not-standing"
  | "removes"
  | "limit"
  | NonNullable<EmailStanding["problem"]>;

/**
 * The first fact that keeps a named direction from being the call's yes, or
 * undefined when every fact allows it. `covered` is the one check's answer
 * without the direction, which already holds the mode's keep and the
 * reviewer's block.
 */
export function directionBar(
  effect: IntegrationActionSpec["effect"],
  covered: ActionCover,
  caller: OutsideCaller,
  facts: DirectionFacts,
): DirectionBar | undefined {
  if (caller.kind === "task") {
    if (caller.reader) return "reader";
    if (caller.mode === "ask" || "refused" in covered || modeKeepOf(covered)) return "mode";
    if (onlyAnswers(caller)) return "answers";
  }
  if (caller.kind === "panel" && caller.own !== true) return "panel";
  if (facts.declined) return "declined";
  if (!facts.stands) return "not-standing";
  if (effect !== "reads" && facts.removes) return "removes";
  if (facts.email?.problem) return facts.email.problem;
  if (facts.email && !(facts.email.left > 0)) return "limit";
  return undefined;
}
