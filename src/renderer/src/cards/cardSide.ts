import type { Card, CardMessageWho } from "@shared/cards";
import { secretKeepFields } from "@shared/secrets";

/**
 * Which side of a card a phone's screen shows, and what came while the other
 * one faced (docs/browser-door.md, "On a phone's screen"): the phone apps'
 * `PhoneCardSide`. Only the person's own act turns a card, but for a refused
 * reply that leaves it no back: an arriving reply goes through `threadHeard`,
 * which turns a card for nothing else, and a revision through nothing here:
 * what it changed is read off the card (`changedBehind`).
 */
export type CardSide = {
  /** The thread shows, on the card's back. */
  back: boolean;
  /** The others' messages there were when the back last showed. */
  seen: number;
  /** The offer the face last showed, kept while the back shows. */
  offer?: string | undefined;
};

/** The messages a person has to be told of: every one but their own. */
export function othersIn(lines: readonly { who: CardMessageWho }[] | undefined): number {
  return lines?.filter((line) => line.who !== "captain").length ?? 0;
}

/** The person turned the card, or sent a reply, which shows the back. */
export function turned(
  side: CardSide | undefined,
  back: boolean,
  others: number,
  offer?: string,
): CardSide {
  if (!back) return { back: false, seen: side?.back ? others : (side?.seen ?? others) };
  return { back: true, seen: others, offer: side?.back ? side.offer : offer };
}

/**
 * A card has a back once its thread holds a line, its app line when it ended
 * included, and from the start where its reply box stands there alone, off
 * the fields it masks.
 */
export function hasBack(
  card: Pick<Card, "author" | "actions" | "ended">,
  messages: number,
): boolean {
  return messages > 0 || card.ended !== undefined || secretKeepFields(card) !== undefined;
}

/**
 * The card's thread was read, a message joined it, or the line of a reply the
 * home refused left it, which takes an empty back with it. `before` is how many of
 * the others' messages this window already had, absent at its first read,
 * whose messages are none of them news.
 */
export function threadHeard(
  side: CardSide | undefined,
  before: number | undefined,
  others: number,
  kept = true,
): CardSide {
  if (!side) return { back: false, seen: before ?? others };
  if (!kept) return turned(side, false, others);
  return side.back ? { ...side, seen: others } : side;
}

/** The others' messages that came since the back last showed. */
export function newReplies(side: CardSide | undefined, others: number): number {
  return !side || side.back ? 0 : Math.max(0, others - side.seen);
}

/** The card was revised while its back showed. */
export function changedBehind(side: CardSide | undefined, offer: string | undefined): boolean {
  return side?.back === true && side.offer !== offer;
}
