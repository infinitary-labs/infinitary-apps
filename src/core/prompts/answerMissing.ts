import type { CaptainFacts } from "../orchestrator/captainWakes";

/** How the answer-delivery retry's wake opens; a scripted stand-in recognizes the retry by it. */
export const ANSWER_MISSING_OPENING = "Nothing took effect after the captain's message";

export function renderAnswerMissing(
  facts: Extract<CaptainFacts, { kind: "answer-missing" }>,
): string {
  const card = facts.aboutCard;
  const about = card?.closed
    ? ` The card "${card.title}" (${card.id}) is closed. Leave it closed.`
    : card
      ? ` It was ${card.messageId !== undefined ? `the captain's message ${card.messageId}, ` : ""}a reply under your card "${card.title}" (${card.id}).`
      : facts.filedOn
        ? ` It was filed on task ${facts.filedOn.id} "${facts.filedOn.title}".`
        : "";
  const refused = facts.withdrawnAnswer
    ? ` The answer card "${facts.withdrawnAnswer}" was withdrawn.`
    : facts.refusal
      ? facts.refusal === "crewmate-owns"
        ? ` Your card was refused because ${facts.ownedBy ? `the crewmate's card ${facts.ownedBy}` : "the crewmate's card"} is already on screen for that work: write on it with emit_card and its id.`
        : " Your card was refused."
      : "";
  if (facts.workEnded?.length) {
    const work = facts.workEnded.map((task) => `${task.id} "${task.title}"`).join(", ");
    return `[fm-op] ${ANSWER_MISSING_ENDED_OPENING}: ${work}, so they have no answer yet. Their words, verbatim: "${facts.excerpt}".${about}${refused} Show them the answer the work found now with emit_card and answering true, from its record. If another task took the work over, link it as the replacement with link_tasks instead. Starting, steering, stopping or closing work and changing settings are refused this turn.`;
  }
  // Under a card, its thread is the one place for the answer (INF-5202):
  // a wake naming two places had the first mate answer in both. A refused
  // card already names where its answer goes.
  let answer =
    " Show them the answer now with emit_card and answering true, or answer in the card's thread; a reaction may stand in only when the message asks for nothing.";
  if (card?.closed) {
    answer =
      facts.refusal || facts.withdrawnAnswer
        ? " Show the answer with emit_card and answering true."
        : " Answer the original message in your final words, which appear beside it.";
  } else if (card && !facts.refusal) {
    answer = ` Answer it once, in that card's thread: emit_card with id ${card.id}, reply and answers_message ${card.messageId ?? "naming their message"}. Change the card itself only when the answer changes what it says. A reaction may stand in only when the message asks for nothing.`;
  }
  return `[fm-op] ${ANSWER_MISSING_OPENING}, so they have no answer yet. Their words, verbatim: "${facts.excerpt}".${about}${refused}${answer} Starting, steering, stopping or closing work and changing settings are refused this turn.`;
}

export const ANSWER_MISSING_ENDED_OPENING =
  "The work for the captain's message ended with no card that answers it";
