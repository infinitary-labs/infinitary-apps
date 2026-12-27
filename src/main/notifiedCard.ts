/**
 * The card a notification's click asked the window to open (docs/view.md,
 * "Notifications"; INF-4243's plan, piece 5: "Notifications appear and open
 * their card"). The click notes it here and tells the window, which takes it
 * (`inf:cards:take-notified`) and says it is done (`inf:cards:opened-notified`)
 * once the card is in front, or once it knows it cannot bring it (the card is
 * closed, cannot come back, or its read failed). A window the click had to open
 * first takes it once it starts, so it never depends on a push reaching a page
 * that is still loading. That answer retires it, so no later window opens it
 * again; the limit covers only a window that never answers.
 */
let notified:
  | { cardId: string; delivery: number; stays: () => boolean; done: () => void }
  | undefined;
let deliveries = 0;
/**
 * How long a click waits for a window that never answers before the next click
 * goes on: a page that cannot load never says whether it opened the card. A
 * window that can answer does so as soon as it knows either outcome.
 */
export const NOTIFIED_OPEN_LIMIT_MS = 30_000;

/**
 * Notes the card a window is to open while `stays` says it shows the first
 * mate the card is from; resolves once that window has answered (opened it, or
 * knows it cannot), another card replaces it, or the limit passes. A window that does not show that
 * first mate, its switch refused, is asked to open nothing.
 */
export function noteNotifiedCard(cardId: string, stays: () => boolean = () => true): Promise<void> {
  notified?.done();
  if (!stays()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(bound);
      if (notified === note) notified = undefined;
      resolve();
    };
    const note = { cardId, delivery: ++deliveries, stays, done };
    const bound = setTimeout(done, NOTIFIED_OPEN_LIMIT_MS);
    bound.unref?.();
    notified = note;
  });
}

/**
 * What a notification's click does: `opening` shows its first mate, in turn
 * with other clicks, and `front` brings its window up. The card is noted
 * inside that turn, and the turn lasts until the window has answered, so a
 * later click neither takes its place nor switches first mates under it
 * (docs/glance.md).
 */
export async function openNotified(
  cardId: string | undefined,
  opening:
    | ((
        then: (restarted: boolean, stays?: () => boolean) => void | Promise<void>,
      ) => Promise<boolean>)
    | undefined,
  front: (restarted: boolean) => void,
): Promise<void> {
  const open = (restarted: boolean, stays?: () => boolean) => {
    const opened = cardId ? noteNotifiedCard(cardId, stays) : undefined;
    front(restarted);
    return opened;
  };
  if (opening) await opening(open).catch(() => false);
  else await open(false);
}

/**
 * A Glance click on a card: the overlay where there is one, else the window.
 * A window that does not show the card's first mate, its switch refused,
 * opens nothing either way; it only comes to the front.
 */
export function openGlanceCard(
  cardId: string,
  stays: () => boolean,
  overlay: ((cardId: string) => void) | null,
  front: () => void,
): Promise<void> {
  const here = stays();
  if (here) noteNoticedCard(cardId);
  if (here && overlay) {
    overlay(cardId);
    return Promise.resolve();
  }
  const opened = noteNotifiedCard(cardId, stays);
  front();
  return opened;
}

/** The card a window is to open now, for a page of the first mate it is from; it stays until that window answers for it, opened or out of reach. */
export function takeNotifiedCard(): { cardId: string | null; delivery?: number } {
  if (!notified?.stays()) return { cardId: null };
  return { cardId: notified.cardId, delivery: notified.delivery };
}

/** A window has answered for this delivery, card in front or known out of reach: a late word for an earlier one changes nothing. */
export function openedNotifiedCard(delivery: number): void {
  if (notified?.delivery === delivery && notified.stays()) notified.done();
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
