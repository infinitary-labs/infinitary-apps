import { join } from "node:path";
import { type OwnBrowser, otherOwnBrowser } from "@shared/ownChrome/browsers";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostOwnChrome, HostOwnChromeWay } from "../host";
import { OwnChromeHere } from "./ownChromeHere";

/**
 * The rules of two browsers (docs/task-browser.md, "Chrome or Edge"): at most
 * one of the person's own is on, and no task has a tab in one that is off; a
 * yes given in one never opens a stopped task or an ask-first site in the
 * other; and a button that named one does nothing in the other.
 *
 * Every order of `STEPS` of the steps below after a page opened in Chrome, and
 * of one fewer after each yes of `AFTER_A_YES`, on the real record, its file and the real browsers over the stand-in host. What
 * is right is worked out from the steps alone.
 */

const STEPS = 4;
const NEWS = "https://news.example/today";
const BANK = "https://bank.example/home";

const EVENTS = [
  "the task opens a page",
  "the task opens a site that asks first",
  "the person presses Cancel in the browser's bar",
  "the person turns Chrome on",
  "the person turns Edge on",
  "the person turns the one that is on off",
  "the person says yes on the task's card",
  "the person presses a button that named the other browser",
  "the app starts again",
] as const;
type Event = (typeof EVENTS)[number];

function orders(length: number): Event[][] {
  return length === 0
    ? [[]]
    : orders(length - 1).flatMap((order) => EVENTS.map((event) => [...order, event]));
}

/** A yes in Chrome to a site that asks first, and one after a stop: what neither may give the task in Edge. */
const AFTER_A_YES: readonly Event[][] = [
  ["the task opens a site that asks first", "the person says yes on the task's card"],
  [
    "the person presses Cancel in the browser's bar",
    "the task opens a page",
    "the person says yes on the task's card",
  ],
];

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await flush();
};

async function run(file: string, order: readonly Event[]) {
  const wrong: string[] = [];
  /** What the steps alone say. */
  let on = "chrome" as OwnBrowser | undefined;
  const waits: Record<OwnBrowser, boolean> = { chrome: false, edge: false };
  const yes: Record<OwnBrowser, boolean> = { chrome: false, edge: false };
  const seen = { yes: 0, refused: 0, edge: 0 };
  /** The browser the way is made for, which is the one a page opens in. */
  let way: Parameters<HostOwnChromeWay["start"]>[0] | undefined;
  const openedIn = new Map<object, OwnBrowser | undefined>();

  const begin = () => {
    const key = (browser: OwnBrowser) => `${browser} key`;
    const h = harness({
      ownChrome: {
        uses: (taskId) => here.choice.uses(taskId),
        browser: () => here.choice.browser(),
        asksFirst: () => here.choice.asksFirst(),
        allowed: (taskId, site) => here.choice.allowed(taskId, site),
        title: (taskId) => taskId,
        profile: () => here.choice.profile(),
        ownWindow: () => false,
        stopped: (taskId) => here.choice.stopped(taskId),
        stop: (taskId) => here.choice.stop(taskId),
        allow: (taskId, sites) => here.choice.allow(taskId, sites),
        refuse: (browser, taskId, sites, was) => here.choice.refuse(browser, taskId, sites, was),
        forget: (taskId) => here.choice.forget(taskId),
      },
    });
    const here: OwnChromeHere = new OwnChromeHere({
      file,
      own: {
        ready: () => way !== undefined,
        gap: async () => undefined,
        open: async () => {
          throw new Error("the stand-in host opens its pages");
        },
        way: {
          cannot: () => undefined,
          start: async (asked) => {
            way = asked;
            asked.trusts(key(asked.browser));
          },
          stop: async ({ browser }) => {
            if (way?.browser === browser) way = undefined;
            return true;
          },
          remove: async () => undefined,
          showStore: async () => undefined,
          openChrome: async () => undefined,
        },
      } satisfies HostOwnChrome,
      off: () => false,
      project: () => null,
      title: (taskId) => taskId,
      browsers: () => h.browsers,
    });
    const push = h.pages.push.bind(h.pages);
    // A page placed against the rule is wrong even if it closes at once.
    h.pages.push = (...pages) => {
      for (const page of pages) {
        if (!page.inOwnChrome) continue;
        openedIn.set(page, way?.browser);
        if (way?.browser === "edge") seen.edge += 1;
        if (!on || way?.browser !== on)
          wrong.push(`a page opened in ${way?.browser}, with ${on} on`);
        else if (waits[on]) wrong.push(`a page opened in ${on}, where the task waits for a yes`);
      }
      return push(...pages);
    };
    return { ...h, here };
  };
  let app = begin();
  await app.here.change({ kind: "on" });
  await app.here.change({ kind: "ask-first", site: "bank.example", ask: true });
  await app.browsers.forTask("t1").navigate({ url: NEWS });
  await settle();
  const live = () => app.pages.filter((page) => page.inOwnChrome && !page.closed);
  if (live().length !== 1) wrong.push("the first page did not open in Chrome");

  const stops = () => {
    if (live().length > 0) waits.chrome = waits.edge = true;
  };
  const turnOn = (browser: OwnBrowser) => {
    if (on !== browser) stops();
    on = browser;
    return app.here.change({ kind: browser === "edge" ? "on-edge" : "on" });
  };
  /** The press of a request card's button, which named `named`. */
  const press = async (named: (shown: OwnBrowser) => OwnBrowser) => {
    const ask = (site: string) =>
      app.browsers.requestHelp("t1", { site, reason: "sign in", after: "read it" });
    let site = "news.example";
    let asked = await ask(site);
    if (!asked.ok) {
      site = "bank.example";
      asked = await ask(site);
    }
    if (!asked.ok) return;
    const fact = app.browsers.fact("t1");
    const chrome = fact?.state === "open" ? fact.chrome : undefined;
    const shown = chrome?.browser ?? "chrome";
    if (chrome && shown !== on) wrong.push(`the card speaks of ${shown}, with ${on} on`);
    const browser = named(shown);
    const before = { waits: waits[browser], yes: yes[browser] };
    if (browser === on) {
      waits[browser] = false;
      if (site === "bank.example") yes[browser] = true;
    }
    const said = await app.browsers.grantOwnChrome("t1", asked.handle, {
      site,
      act: "use",
      ...(browser === "edge" ? { browser } : {}),
    });
    if (said.ok && browser !== on) wrong.push(`a button that named ${browser} opened ${on}`);
    if (said.ok) seen.yes += 1;
    else {
      waits[browser] = before.waits;
      yes[browser] = before.yes;
      if (browser !== on) seen.refused += 1;
      await app.browsers.forTask("t1").close({ withdraw: true });
    }
  };
  const steps: Record<Event, () => unknown> = {
    "the task opens a page": () => app.browsers.forTask("t1").navigate({ url: NEWS }),
    "the task opens a site that asks first": () =>
      app.browsers.forTask("t1").navigate({ url: BANK }),
    "the person presses Cancel in the browser's bar": () => {
      stops();
      for (const page of live()) page.inOwnChrome?.onStopped();
    },
    "the person turns Chrome on": () => turnOn("chrome"),
    "the person turns Edge on": () => turnOn("edge"),
    "the person turns the one that is on off": () => {
      const was = on;
      stops();
      on = undefined;
      return was && app.here.change({ kind: was === "edge" ? "off-edge" : "off" });
    },
    "the person says yes on the task's card": () => press((shown) => shown),
    "the person presses a button that named the other browser": () => press(otherOwnBrowser),
    "the app starts again": async () => {
      app.browsers.closeAll();
      way = undefined;
      app = begin();
      await app.here.open();
    },
  };
  for (const step of order) {
    await Promise.resolve(steps[step]()).catch((error: unknown) => wrong.push(String(error)));
    await settle();
    const view = await app.here.view();
    if (view.on && view.edge?.on) wrong.push(`${step}: both are on`);
    if (view.on !== (on === "chrome") || view.edge?.on !== (on === "edge"))
      wrong.push(`${step}: the one on is not the last turned on`);
    for (const page of live()) {
      if (openedIn.get(page) !== on)
        wrong.push(`${step}: a tab in ${openedIn.get(page)}, with ${on} on`);
      if (on && waits[on]) wrong.push(`${step}: back in ${on} with no yes there`);
      if (on && page.current.startsWith(BANK) && !yes[on])
        wrong.push(`${step}: a site that asks first in ${on} with no yes there`);
    }
  }
  app.browsers.closeAll();
  return { wrong, seen };
}

it("keeps tasks in the one browser that is on, and each yes in the browser it was given for, in every order of steps", async () => {
  const failures: string[] = [];
  const seen = { yes: 0, refused: 0, edge: 0 };
  const scratch = scratchDir("infinitary-own-browsers-");
  const every = [
    ...orders(STEPS),
    ...AFTER_A_YES.flatMap((first) => orders(STEPS - 1).map((order) => [...first, ...order])),
  ];
  for (const [at, order] of every.entries()) {
    const one = await run(join(scratch, `${at}.json`), order);
    if (one.wrong.length > 0) failures.push(`${order.join(" > ")}: ${one.wrong.join("; ")}`);
    for (const key of ["yes", "refused", "edge"] as const) seen[key] += one.seen[key];
  }
  expect(failures.slice(0, 10)).toEqual([]);
  // The orders do reach what the rules are about.
  expect(seen.yes).toBeGreaterThan(100);
  expect(seen.refused).toBeGreaterThan(100);
  expect(seen.edge).toBeGreaterThan(100);
}, 60_000);
