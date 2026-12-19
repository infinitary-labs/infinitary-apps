// @ts-check
/**
 * The identity rows of Observe's detail header that read the host's own
 * records: how a session was routed and its open card threads.
 *
 * @typedef {import("@shared/observe").ObserveSessionSummary} Session
 * @typedef {import("@shared/observe").ObserveSessionDetail} Detail
 */
import { el } from "./dom.frame.js";

/**
 * How this crewmate's work was routed (intelligence-bucket routing S5).
 * The tier is computed from the work's shape, so the model alone does not
 * say why: the rule that chose the slot, the slot the ladder could
 * actually serve, and how the kind was established are the rest of it.
 * Absent facts are simply not rendered - Observe never invents a tier.
 * @param {NonNullable<Session["routing"]>} routing
 */
export function routingLine(routing) {
  /** @type {string[]} */
  const parts = [];
  if (routing.rule) parts.push(`rule ${routing.rule}`);
  if (routing.tier) parts.push(`tier ${routing.tier}`);
  // Only a serving that differs is worth a word: saying "served high" on
  // a high tier would be noise, and saying nothing on a fallback would
  // hide the one fact the header exists for.
  if (routing.served && routing.served !== routing.tier) {
    parts.push(`served ${routing.served}`);
  }
  if (routing.kind) {
    parts.push(routing.kindSource ? `${routing.kind} (${routing.kindSource})` : routing.kind);
  }
  // The delivery rigor beside the tier (phase 3): how carefully the work
  // ships, a builder's review verdict with its risk, and on a review task
  // the builder it reads - absent facts stay unrendered like the rest.
  if (routing.deliverable) parts.push(`delivers ${routing.deliverable}`);
  if (routing.rigor) parts.push(`rigor ${routing.rigor}`);
  if (routing.review) parts.push(`review ${routing.review}`);
  if (routing.reviewOf) parts.push(`reviews ${routing.reviewOf}`);
  if (parts.length === 0) return null;
  return el(
    "div",
    { class: "header-identity", "data-observe-routing": "" },
    parts.map((part) => el("span", null, [part])),
  );
}

/**
 * Card threads on this session (cards-as-threads phase 2). Same identity
 * row as routing: one span per card that has messages.
 *
 * @param {NonNullable<Detail["threads"]>} threads
 */
export function threadsLine(threads) {
  return el(
    "div",
    { class: "header-identity", "data-observe-threads": "" },
    threads.map((thread) => {
      const last = thread.messages[thread.messages.length - 1];
      const who = last?.who ?? "host";
      return el("span", null, [`${thread.title}: ${thread.messages.length} · last ${who}`]);
    }),
  );
}
