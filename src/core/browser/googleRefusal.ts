import { HERE } from "@shared/deviceNames";
import type { HostBrowserEngine } from "../host";
import { browserCommand } from "./commandWords";

/**
 * Google's own page refusing a sign-in ("Couldn't sign you in: This browser
 * or app may not be secure"), at `/v3/signin/rejected` and, in its older
 * flow, `/signin/rejected` on accounts.google.com.
 */
const REJECTED_PATH = /^(?:\/v\d+)?\/signin\/rejected(?:\/|$)/;

/**
 * Which kind of browser Google is refusing a sign-in in, while a page rests
 * on its refusal (docs/task-browser.md, "Google's sign-in"). Google refuses a
 * browser built into an app at the address step whatever Infinitary does, so
 * the built-in engine never poses as Google Chrome: the way out is the
 * installed Chrome, which Google accepts. It refuses that one too while Hide
 * task browsers starts it headless. Nothing has shown Google refusing any
 * other installed browser, so that is not claimed.
 */
export function googleRefusalIn(
  url: string,
  engine: HostBrowserEngine | undefined,
): "built-in" | "hidden" | undefined {
  if (!engine || !onRefusalPage(url)) return undefined;
  if (engine.kind === "built-in") return "built-in";
  return engine.hidden ? "hidden" : undefined;
}

/** That refusal as the browser's fact carries it, for the view's line. */
export function googleRefusalFact(
  url: string,
  engine: HostBrowserEngine | undefined,
): { googleRefused?: true; googleRefusedHidden?: true } {
  const refused = googleRefusalIn(url, engine);
  if (refused === "built-in") return { googleRefused: true };
  return refused === "hidden" ? { googleRefusedHidden: true } : {};
}

function onRefusalPage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname === "accounts.google.com" &&
    REJECTED_PATH.test(parsed.pathname)
  );
}

/**
 * What the crewmate's first look after the captain returned its browser
 * says when the page is Google's refusal: asking the captain again on this
 * browser cannot help, and the captain needs to hear what does.
 */
export function googleRefusalPageWords(refused: "built-in" | "hidden"): string {
  if (refused === "hidden") {
    // i18n-exempt: served only to the crewmate's model
    return `This page is Google's refusal of the sign-in: Google refuses a browser with no window, and this one has none because Hide task browsers was on when it started. Asking the captain to sign in again in this browser cannot help. Say in your report that turning off Hide task browsers in Settings, Integrations lets task browsers sign in to Google, but that a browser opened while any other hidden one is still open on ${HERE.this} can join it and be hidden too. Once the setting is off and every hidden task browser there has closed, other tasks' included, stop this browser with ${browserCommand("stop")} and open the page again with ${browserCommand("open <url>")}: the new browser then has a window.`;
  }
  // i18n-exempt: served only to the crewmate's model
  return `This page is Google's refusal of the sign-in: Google refuses browsers built into apps, and this browser runs Infinitary's built-in engine because no Google Chrome it can use is on ${HERE.this}. Asking the captain to sign in again in this browser cannot help. Say in your report that installing or updating Google Chrome on ${HERE.this} lets task browsers sign in to Google; once it is there, stop this browser with ${browserCommand("stop")} and open the page again with ${browserCommand("open <url>")}, and the new browser uses Chrome.`;
}
