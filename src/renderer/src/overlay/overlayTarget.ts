/**
 * Which card the card overlay shows first (docs/card-overlay.md, "Which
 * card it shows"), from the stack as this window draws it - put-aside cards
 * and the ones the project focus holds back are not on it:
 *
 * 0. the card a click on the glance asked for, while it is on the stack;
 * 1. the card the newest notification on this computer was about, while it
 *    is still on the stack and still asks for a choice;
 * 2. else the first card on the stack that asks for a choice;
 * 3. else the card the stack shows now.
 *
 * Null when the stack is empty: the overlay then says so and takes no keys.
 */
export function overlayTarget(
  stack: readonly { id: string; actions: readonly unknown[] }[],
  shownId: string | undefined,
  noticedId: string | null,
  askedId?: string | null,
): string | null {
  // A click on the glance pointed at this card: it shows whether or not it asks.
  const pointed = askedId ? stack.find((entry) => entry.id === askedId) : undefined;
  if (pointed) return pointed.id;
  const asks = (entry: { actions: readonly unknown[] }) => entry.actions.length > 0;
  const noticed = noticedId ? stack.find((entry) => entry.id === noticedId) : undefined;
  if (noticed && asks(noticed)) return noticed.id;
  const decision = stack.find(asks);
  if (decision) return decision.id;
  if (shownId && stack.some((entry) => entry.id === shownId)) return shownId;
  return stack[0]?.id ?? null;
}

/**
 * Whether a card a click asked for can be brought forward now: it is on the stack, or the project focus holds it
 * back (docs/project-focus.md: pointing at a held card lets it through without moving the focus, and the glance
 * lists held cards too).
 */
export function reachableCard(
  stack: readonly { id: string }[],
  heldBackIds: readonly string[],
  cardId: string,
): boolean {
  return stack.some((entry) => entry.id === cardId) || heldBackIds.includes(cardId);
}

/**
 * The card a click on the glance asked for, kept by the overlay's page from the click to the moment its card is
 * shown (docs/glance.md, "A click"): the newest click wins, whether it came before the page's first read was
 * answered or before its card reached this page's stack, and none is dropped.
 */
export class AskedCard {
  private wanted: string | null = null;
  private started = false;

  /** A click named this card. */
  ask(cardId: string): void {
    this.wanted = cardId;
  }

  /**
   * The first read is answered with `first`, the card asked when it was read. Gives the card to show: a click
   * that came meanwhile is newer. One whose card is not on the stack yet is still waited for.
   */
  start(first: string | null, onStack: (cardId: string) => boolean): string | null {
    const newest = this.wanted ?? first;
    this.wanted = newest !== null && !onStack(newest) ? newest : null;
    this.started = true;
    return newest;
  }

  /** The card to bring to the front now, once: asked, the page started, and its card is on the stack. */
  due(onStack: (cardId: string) => boolean): string | null {
    if (!this.started || this.wanted === null || !onStack(this.wanted)) return null;
    const cardId = this.wanted;
    this.wanted = null;
    return cardId;
  }
}
