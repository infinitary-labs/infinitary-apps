import { type Card, cardWord } from "@shared/cards";
import type { TaskGate } from "../storage/taskRecords";
import { cardEmitter } from "./cardIds";
import { asksAbout } from "./reviewCard";
import type { StackHold } from "./stackHold";

/** Open is a lifecycle fact, not a witness that the captain has something to answer. */
export function idleCardFacts(
  cards: Iterable<Card>,
  holdOf: (id: string) => StackHold | undefined,
  tasks: Parameters<typeof asksAbout>[2],
  taskId: string,
  gate: TaskGate | null,
  waiting: boolean,
  finished: boolean,
) {
  let decision = false;
  let any = false;
  let own = false;
  let aside = false;
  for (const card of cards) {
    const named = gate?.kind === "captain" && gate.ref === card.id;
    const about = asksAbout(card, taskId, tasks);
    if (!named && !about) continue;
    const holdsDecision = named || cardWord(card) === "decision";
    const crew = about && cardEmitter(card.id, card.taskId ?? taskId) === "crewmate";
    const hold = holdOf(card.id);
    if (!hold) {
      any = true;
      decision ||= holdsDecision;
      own ||= crew;
    } else if (hold.why === "aside") {
      // Putting a card away is not acknowledgement (INF-1879). Its wait
      // stays the captain's, without saying the card is on screen.
      aside ||= holdsDecision || waiting || (finished && crew);
    }
  }
  return { decision, any, own, aside };
}
