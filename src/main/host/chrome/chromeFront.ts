/**
 * The app the person has in front on a Mac, kept there while a task browser's
 * page opens (docs/task-browser.md, "The person's own browser on a Mac").
 * Chrome brings itself to the front for a page that opens, above all in a
 * window of its own, and neither Chrome nor macOS has a way to refuse that, so
 * the front goes back as macOS tells of it.
 */

/** What macOS tells of the app in front, and the one ask the app makes of it. */
export type MacFront = {
  /** The process of the app in front, if there is one. */
  pid: () => number | undefined;
  /** Bring a running app to the front, as clicking one of its windows does. */
  bring: (pid: number) => void;
  /** Hear of each app that comes to the front, until the answer is called. */
  onChange: (heard: () => void) => () => void;
};

/**
 * How long before the host hears of a page Chrome may be seen in front for it.
 * Chrome tells of the page first, but a busy app reads the two in either order.
 */
const JUST_BEFORE_MS = 250;

/**
 * Over an app in full screen, macOS slides to the Space Chrome's window opens
 * in, and as it gets there, some 0.4 s after Chrome took the front, gives it
 * to Chrome again. An app given the front within about 25 ms of that stays
 * off screen, active on a Space macOS no longer goes back to. So a Chrome in
 * front again this long after it first was keeps it for `SLIDE_ENDS_MS`.
 */
const SLIDES_MS = { from: 250, to: 1_000 };
export const SLIDE_ENDS_MS = 40;

export type FrontWatch = {
  /** Look now, as a page starts to open: Chrome may be in front for it already. */
  look: () => void;
  stop: () => void;
};

/** Watch one task browser's Chrome, by its process; `takes` says whether it is taking the front by itself. */
export type WatchFront = (pid: number, takes: () => boolean) => FrontWatch;

/**
 * One for every task browser of the app, so a Chrome that takes the front from
 * another's window the captain is in gives it back to that one.
 */
export function createFrontWatch(mac: MacFront): WatchFront {
  const watched = new Map<number, () => boolean>();
  /** The app the person has in front: the last one there that did not take it by itself. */
  let theirs: number | undefined;
  /** The one before it, and when it changed, in ms since the epoch. */
  let before: number | undefined;
  let changedAt = 0;
  /** When Chrome first took the front for the page opening now, in ms since the epoch. */
  let tookAt = 0;
  /** The wait for macOS's slide to end. */
  let slide: ReturnType<typeof setTimeout> | undefined;
  let stopHearing: (() => void) | undefined;

  const look = (slid = false): void => {
    const pid = mac.pid();
    if (pid === undefined) return;
    if (!watched.get(pid)?.()) {
      if (pid === theirs) return;
      before = theirs;
      theirs = pid;
      changedAt = Date.now();
      return;
    }
    if (pid === theirs && Date.now() - changedAt < JUST_BEFORE_MS) theirs = before;
    if (theirs === undefined || theirs === pid || slide) return;
    const since = Date.now() - tookAt;
    if (!slid && since > SLIDES_MS.from && since < SLIDES_MS.to) {
      slide = setTimeout(() => {
        slide = undefined;
        tookAt = 0;
        look(true);
      }, SLIDE_ENDS_MS);
      return;
    }
    if (!slid && since >= SLIDES_MS.to) tookAt = Date.now();
    mac.bring(theirs);
  };

  return (pid, takes) => {
    watched.set(pid, takes);
    stopHearing ??= mac.onChange(() => look());
    look();
    return {
      look: () => look(),
      stop: () => {
        watched.delete(pid);
        if (watched.size > 0) return;
        clearTimeout(slide);
        slide = undefined;
        stopHearing?.();
        stopHearing = undefined;
        theirs = undefined;
        before = undefined;
      },
    };
  };
}
