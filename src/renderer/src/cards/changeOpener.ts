import * as m from "@shared/i18n/messages.generated";
import { SETTLE_CHANGE_MARK, splitSettleFacts } from "@shared/settleFacts";

/**
 * The entry to a change's files (docs/card-authoring.md, "Reading a change's
 * lines"). The home marks the fact that opens them in a merge card's strip,
 * and only a window that has the reader makes the mark a control, so an older
 * one goes on drawing the plain count.
 */

/** The action the strip's control raises: the window's own, which no card declares. */
export const READ_CHANGE = "inf-read-change";

const ARROW =
  '<svg class="inf-foot-open-arrow" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>'; // i18n-exempt: markup

/** A body, or a strip alone, with its marked fact a button that opens the change. */
export function withChangeOpener(body: string): string {
  const strip = splitSettleFacts(body);
  if (!strip?.facts.includes(SETTLE_CHANGE_MARK)) return body;
  const page = new DOMParser().parseFromString(strip.facts, "text/html");
  const fact = page.querySelector<HTMLElement>(`[${SETTLE_CHANGE_MARK}]`);
  if (!fact) return body;
  const button = page.createElement("button");
  button.type = "button";
  button.className = "inf-foot-open";
  button.setAttribute("data-inf-action", READ_CHANGE);
  // The count's own name says the lines in words; the words in its place are their own.
  if (fact.title) button.setAttribute("aria-label", m.uiChangeReaderOpen({ lines: fact.title }));
  button.append(...fact.childNodes);
  button.insertAdjacentHTML("beforeend", ARROW);
  fact.append(button);
  return `${strip.body.slice(0, strip.at)}${page.body.innerHTML}${strip.body.slice(strip.at)}`;
}
