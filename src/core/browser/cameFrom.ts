import { type HostLoadOutcome, LOAD_ABORTED } from "../host";
import { type Browser, type PageEntry, siteOf } from "./browserRecord";
import { signInSite } from "./webSignIns";

/** One site a page came through. */
export type Step = {
  site: string;
  /** It only redirected the page on, and showed nothing. */
  sentOn?: true;
  /** The captain went there while holding the browser, which its crewmate is never told. */
  captains?: true;
};

/**
 * Where a page came from, for the offer of a kept sign-in
 * (docs/task-browser.md, "Where the browser came from"): the sites it came
 * through since an address was last opened in it, in order, whether they showed
 * a page or only redirected it on, and the page's own place among them (`at`),
 * which Back and Forward move. That address's own site comes first, even when
 * it sent the page on before showing anything.
 */
export type CameThrough = { sites: readonly Step[]; at: number };

function stepTo(browser: Browser, url: string): Step[] {
  if (!/^https?:\/\//i.test(url)) return [];
  const held = browser.control === "captain" || browser.control === "taking";
  return [{ site: signInSite(siteOf(url)), ...(held ? { captains: true as const } : {}) }];
}

/** An address is being opened in the page, by its crewmate or the captain: nothing before it counts. */
export function openedIn(browser: Browser, entry: PageEntry, url: string): void {
  entry.through = { sites: stepTo(browser, url), at: 0 };
}

/** `openedIn` around its load: one that ends leaving the page where it was, as a download does, leaves where it came from too. */
export async function opening<T extends HostLoadOutcome | undefined>(
  browser: Browser,
  entry: PageEntry,
  url: string,
  load: () => Promise<T>,
): Promise<T> {
  const before = entry.through;
  openedIn(browser, entry, url);
  const opened = entry.through;
  const outcome = await load();
  // Any other failure leaves the engine's error page, at the new address.
  const stayed = !outcome || (!outcome.ok && outcome.code === LOAD_ABORTED);
  if (stayed && entry.through === opened) entry.through = before;
  return outcome;
}

/** Back or Forward, whose first move is through the page's history. */
export async function goingThrough<T>(
  entry: PageEntry,
  go: "back" | "forward",
  load: () => Promise<T>,
): Promise<T> {
  entry.going = go;
  try {
    return await load();
  } finally {
    entry.going = undefined;
  }
}

/** The page moved to an address, by a link, a redirect or its history; `sentOn` when that address only redirected it on. */
export function movedTo(browser: Browser, entry: PageEntry, url: string, sentOn?: true): void {
  const going = entry.going;
  entry.going = undefined;
  const [to] = stepTo(browser, url);
  if (!to) return;
  const step: Step = sentOn ? { ...to, sentOn } : to;
  const { sites, at } = entry.through ?? { sites: [], at: -1 };
  const here = sites[at];
  if (here?.site === step.site) {
    // A new record all the same: `opening` tells by it that the address showed.
    entry.through = { sites: here.sentOn && !sentOn ? sites.with(at, step) : sites, at };
    return;
  }
  if (going) {
    const there =
      going === "back"
        ? sites.slice(0, at).findLastIndex((one) => one.site === step.site)
        : sites.findIndex((one, place) => place > at && one.site === step.site);
    // A history move past an opened address leaves where the page came from unknown.
    entry.through = there === -1 ? { sites: [step], at: 0 } : { sites, at: there };
    return;
  }
  entry.through = { sites: [...sites.slice(0, at + 1), step], at: at + 1 };
}

/** The sites before the page's own, oldest first; none when where it came from is unknown. */
export function cameThrough(entry: PageEntry, site: string): readonly Step[] {
  const { sites, at } = entry.through ?? { sites: [], at: -1 };
  return sites[at]?.site === signInSite(site) ? sites.slice(0, at) : [];
}
