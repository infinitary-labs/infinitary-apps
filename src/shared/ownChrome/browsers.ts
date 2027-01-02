/**
 * The browsers a person's own one may be (docs/task-browser.md, "The person's
 * own Chrome"): one extension, one relay and one set of rules for each. A
 * field that names none is Chrome's, as every one was before Edge.
 */
export const OWN_BROWSERS = ["chrome", "edge"] as const;
export type OwnBrowser = (typeof OWN_BROWSERS)[number];

// i18n-exempt: product names, the same in every language
const NAMES = { chrome: "Chrome", edge: "Edge" } as const;
// i18n-exempt: product names, the same in every language
const FULL_NAMES = { chrome: "Google Chrome", edge: "Microsoft Edge" } as const;

/** What the person calls it. */
export const ownBrowserName = (browser: OwnBrowser = "chrome"): string => NAMES[browser];

/** Its product's whole name, for where it is not installed. */
export const ownBrowserFullName = (browser: OwnBrowser = "chrome"): string => FULL_NAMES[browser];

export const otherOwnBrowser = (browser: OwnBrowser): OwnBrowser =>
  browser === "edge" ? "chrome" : "edge";

/** The field that names it in what passes between computers and is kept: absent for Chrome. */
export const ownBrowserField = (browser: OwnBrowser): { browser?: "edge" } =>
  browser === "edge" ? { browser } : {};
