/**
 * The card a notification's click asked the window to open (docs/view.md,
 * "Notifications"; INF-4243's plan, piece 5: "Notifications appear and open
 * their card"). The click notes it here and tells the window, which takes it
 * (`inf:cards:take-notified`) and brings that card to the front; a window
 * the click had to open first takes it once it starts, so it never depends
 * on a push reaching a page that is still loading. Taking it clears it, so
 * no later window opens it again.
 */
let notified: string | null = null;

export function noteNotifiedCard(cardId: string): void {
  notified = cardId;
}

/**
 * What a notification's click does: `opening` shows its first mate, in turn
 * with other clicks, and `front` brings its window up. The card is noted
 * inside that turn, so a later click's card never takes its place while this
 * one waits for its first mate (docs/glance.md).
 */
export async function openNotified(
  cardId: string | undefined,
  opening: ((then: (restarted: boolean) => void) => Promise<boolean>) | undefined,
  front: (restarted: boolean) => void,
): Promise<void> {
  const open = (restarted: boolean) => {
    if (cardId) noteNotifiedCard(cardId);
    front(restarted);
  };
  if (opening) await opening(open).catch(() => false);
  else open(false);
}

export function takeNotifiedCard(): string | null {
  const cardId = notified;
  notified = null;
  return cardId;
}

/**
 * The card the newest notification on this computer was about, kept apart
 * from the click's: the card overlay reads it to know which card to show
 * first (docs/card-overlay.md, "Which card it shows"). Reading it takes
 * nothing, so a notification's own click still opens its card in the window.
 */
let noticed: string | null = null;
const noticeListeners = new Set<() => void>();

export function noteNoticedCard(cardId: string): void {
  noticed = cardId;
  for (const listener of noticeListeners) listener();
}

/** Hears each notification about a card: the overlay loads its page then (`CardOverlayController.noticed`). */
export function onNoticedCard(listener: () => void): () => void {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

export function noticedCard(): string | null {
  return noticed;
}
