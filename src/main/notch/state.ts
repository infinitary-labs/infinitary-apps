/**
 * Which state the glance is in (docs/glance.md, "What shows"), as typed facts
 * only: the switch, the two counts and what this display and this computer
 * are doing. Nothing here reads a person's words.
 */
export const POP_MS = 6000;
export const HOVER_MS = 300;

export type GlanceFacts = {
  /** This computer's switch in Settings, General. */
  on: boolean;
  /** Crew working and cards waiting, from the phone's glance. */
  working: number;
  waiting: number;
  /** An Infinitary window is in front. */
  appInFront: boolean;
  /** This display shows a full-screen app or hides its menu bar. */
  displayCovered: boolean;
  locked: boolean;
};

/** Hidden when both counts are zero, a window of the app is in front, the display is covered, or the screen is locked. */
export function glanceShows(facts: GlanceFacts): boolean {
  if (!facts.on) return false;
  if (facts.working + facts.waiting <= 0) return false;
  return !facts.appInFront && !facts.displayCovered && !facts.locked;
}

/** One pop: the words the system notification would have carried, and the card it is about. */
export type Pop = {
  /** This pop's own number: the page names the one it drew by it. */
  seq: number;
  cardId: string;
  /** What a click on the notification does first, such as showing the first mate it is from (`HostNotifications.show`'s `opening`). */
  opening?: ((then?: (restarted: boolean) => void | Promise<void>) => Promise<boolean>) | undefined;
  /** The ask line, such as "Decision · Project". */
  title: string;
  /** The first mate it is from, named first when a person keeps several. */
  subtitle?: string;
  /** The card's name, the first line of the notification's body. */
  body: string;
  /** Called once if the pop is dropped before it was ever drawn: the notification it replaced posts then. */
  lost?: () => void;
  /** Set when the page took the pop's words, so a later hide has nothing left to post. */
  seen?: boolean;
};

/**
 * The pops one display owes: the one on screen, and the ones that arrived
 * while it was there, which wait and are counted. A card that pops twice
 * (a new card, then its reply) shows each time.
 */
export class PopQueue {
  private shown: Pop | undefined;
  private later: Pop[] = [];

  add(pop: Pop): void {
    if (this.shown) this.later.push(pop);
    else this.shown = pop;
  }

  /** The pop on screen, and how many wait behind it. */
  current(): { pop: Pop; more: number } | undefined {
    return this.shown ? { pop: this.shown, more: this.later.length } : undefined;
  }

  /** The shown pop's time is up, or it was clicked: the next one, if any, takes its place. */
  finish(): void {
    this.shown = this.later.shift();
  }

  /** Nothing shows any more, so nothing waits to. The pops it drops are returned. */
  clear(): Pop[] {
    const dropped = this.shown ? [this.shown, ...this.later] : [];
    this.shown = undefined;
    this.later = [];
    return dropped;
  }
}
