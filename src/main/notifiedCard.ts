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
let accepted: (() => void) | undefined;
/**
 * How long a click waits for a window to take its card before the next click
 * goes on: a page that cannot load, or cannot read its first mate's cards,
 * never takes it.
 */
export const NOTIFIED_TAKE_LIMIT_MS = 10_000;

/** Notes the card a window is to open; resolves once a window takes it, another card replaces it, or the limit passes. */
export function noteNotifiedCard(cardId: string): Promise<void> {
  accepted?.();
  notified = cardId;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(bound);
      if (accepted === done) accepted = undefined;
      resolve();
    };
    const bound = setTimeout(done, NOTIFIED_TAKE_LIMIT_MS);
    bound.unref?.();
    accepted = done;
  });
}

/**
 * What a notification's click does: `opening` shows its first mate, in turn
 * with other clicks, and `front` brings its window up. The card is noted
 * inside that turn, and the turn lasts until the window takes it, so a later
 * click neither takes its place nor switches first mates under it
 * (docs/glance.md).
 */
export async function openNotified(
  cardId: string | undefined,
  opening: ((then: (restarted: boolean) => void | Promise<void>) => Promise<boolean>) | undefined,
  front: (restarted: boolean) => void,
): Promise<void> {
  const open = (restarted: boolean) => {
    const taken = cardId ? noteNotifiedCard(cardId) : undefined;
    front(restarted);
    return taken;
  };
  if (opening) await opening(open).catch(() => false);
  else await open(false);
}

export function takeNotifiedCard(): string | null {
  const cardId = notified;
  notified = null;
  accepted?.();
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
