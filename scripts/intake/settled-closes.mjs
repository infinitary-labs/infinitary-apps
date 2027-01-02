/**
 * What becomes of the issues GitHub closed as fixed or repeated (docs/outside-intake.md, "Rechecked
 * closes"): which of them the crew reads again, and when GitHub stops closing. Both sides ask here.
 */

import { CLOSED_AS_SETTLED, CLOSED_WRONGLY } from "../intake-labels.mjs";
import { dayOf } from "./shadow/day.mjs";

/** One close in this many is read again, by the issue's number. */
export const ONE_IN = 10;
/** Closes in a row of which `MOST_WRONG` wrong ones stop GitHub's closing. */
export const IN_A_ROW = 20;
export const MOST_WRONG = 2;

const at = (iso) => Date.parse(iso ?? "");

/** The path of one page of the issues GitHub closed this way, open again or not, under `base`. */
export const settledPath = (base, page) => `${base}/issues?state=all&labels=${encodeURIComponent(CLOSED_AS_SETTLED)}&sort=created&direction=asc&per_page=100&page=${page}`;

/** Whether a close proved wrong: the issue is open again, or was, which its label still says once it closed for another reason. */
export const provedWrong = (item) => item.state === "open" || (item.labels ?? []).some((label) => label.name === CLOSED_WRONGLY);

/** When an issue last got the label, from its events as GitHub or a saved read holds them; not finite when none says. */
export const labeledAt = (events) => Math.max(...events.filter((event) => event.event === "labeled" && (event.label?.name ?? event.label_name) === CLOSED_AS_SETTLED).map((event) => at(event.created_at)));

/**
 * The closes that stop GitHub's closing, by number, or none: those that proved wrong, when any `IN_A_ROW` closes in a
 * row hold `MOST_WRONG` of them. `items` are the issues that carry the label and `times` when each
 * wrong one got it. One whose time is unknown counts beside every other, so a failed read stops closing.
 */
export function wrongCloses(items, times) {
  const closes = items.map((item) => ({ number: item.number, wrong: provedWrong(item), at: provedWrong(item) ? (times[item.number] ?? Number.NaN) : at(item.closed_at) }));
  const unknown = closes.filter((each) => each.wrong && !Number.isFinite(each.at));
  const known = closes.filter((each) => !unknown.includes(each)).sort((a, b) => a.at - b.at || a.number - b.number);
  const stopping = new Set();
  for (let end = 0; end < Math.max(known.length, 1); end++) {
    const wrong = [...known.slice(Math.max(0, end + 1 - IN_A_ROW), end + 1).filter((each) => each.wrong), ...unknown];
    if (wrong.length >= MOST_WRONG) for (const { number } of wrong) stopping.add(number);
  }
  return [...stopping].sort((a, b) => a - b);
}

/** The same, read from GitHub now with a `gitHubReader`. */
export async function readWrongCloses(gh) {
  const items = await gh.readAll(settledPath("/{repo}", 1));
  const times = {};
  for (const { number } of items.filter(provedWrong)) times[number] = labeledAt(await gh.readAll(`/{repo}/issues/${number}/events?per_page=100`));
  return wrongCloses(items, times);
}

/** The closes of the Pacific day before `now` that the crew reads again. */
export function closesToRecheck(items, now) {
  // Noon of today, less a day, is yesterday however long a clock change makes either.
  const yesterday = new Date(Date.parse(`${dayOf(now)}T12:00:00Z`) - 24 * 60 * 60_000).toISOString().slice(0, 10);
  return items
    .filter((item) => !provedWrong(item) && item.number % ONE_IN === 0 && dayOf(at(item.closed_at)) === yesterday)
    .map((item) => item.number)
    .sort((a, b) => a - b);
}
