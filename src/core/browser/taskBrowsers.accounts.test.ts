import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { WebSignIns } from "./webSignIns";

/**
 * Accounts signed in through (docs/task-browser.md, "Accounts signed in
 * through"): the ask that a sign-in made through any other account, such as
 * Google's or GitHub's, is kept and usable as its own.
 */

const cookie = (domain: string, value: string, hostOnly = true): HostCookie => ({
  name: "sid",
  value,
  domain,
  hostOnly,
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
});

const CLUB = "https://club.example/";
const CONSOLE = "https://console.account.example/";
const TAKEN = { session: "", generation: 1 };

/** A task whose captain signed in to the club through the account, and passed a redirect on the way. */
async function signedInThrough({
  account = "site",
  ...options
}: Pick<NonNullable<Parameters<typeof harness>[0]>, "refuseOpen" | "ownChrome"> & {
  account?: "site" | "host";
} = {}) {
  const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
  const h = harness({ signIns, now: () => 1_000, ...options });
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: CLUB });
  const handle = { ...TAKEN, session: h.browsers.session };
  await h.browsers.requestHelp("t1", {
    site: "club.example",
    reason: "The club page needs your sign-in",
    after: "read it",
    signIn: true,
  });
  await h.browsers.takeControl("t1", handle);
  const page = h.pages.at(-1) as FakePage;
  const press = () =>
    h.browsers.captainInput("t1", {
      kind: "pointer",
      type: "down",
      x: 1,
      y: 1,
      button: "left",
      clickCount: 1,
      modifiers: 0,
    });
  await press();
  await page.load("https://login.account.example/authorize");
  await press();
  // A page only passed through stores a cookie too.
  h.kept.cookies.cookies = [
    account === "site"
      ? cookie("account.example", "account", false)
      : cookie("login.account.example", "account"),
  ];
  await page.load("https://redirect.example/hop");
  h.kept.cookies.cookies.push(cookie("redirect.example", "hop"));
  h.kept.cookies.cookies.push(cookie("club.example", "club"));
  await page.load(CLUB);
  return { ...h, signIns, browser, page, handle };
}

const listed = (signIns: WebSignIns) =>
  signIns
    .list()
    .map(({ site, automatic }) => [site, automatic === true])
    .sort();

describe("a sign-in made through another account", () => {
  it("is asked about beside the site and kept as its own entry with its own rule", async () => {
    const { browsers, signIns, handle } = await signedInThrough();
    expect(browsers.fact("t1")).toMatchObject({ accounts: [{ site: "account.example" }] });
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: false }],
    });
    expect(listed(signIns)).toEqual([
      ["account.example", false],
      ["club.example", true],
    ]);
  });

  it("is not kept unless the question showed it", async () => {
    const { browsers, signIns, handle } = await signedInThrough();
    const answer = await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "redirect.example", automatic: true }],
    });
    expect(listed(signIns)).toEqual([["club.example", true]]);
    expect(answer).toMatchObject({
      ok: true,
      warning: expect.stringContaining("redirect.example"),
    });
  });

  it("is kept under the name the question showed when a later cookie widens it", async () => {
    const { browsers, signIns, handle, kept } = await signedInThrough({ account: "host" });
    expect(browsers.fact("t1")).toMatchObject({ accounts: [{ site: "login.account.example" }] });
    // Stored with no page opened since, so the question never showed the wider name.
    kept.cookies.cookies.push({ ...cookie("account.example", "late", false), name: "late" });
    const answer = await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "login.account.example", automatic: false }],
    });
    expect(listed(signIns)).toEqual([
      ["club.example", true],
      ["login.account.example", false],
    ]);
    expect(answer).toEqual({ ok: true });
  });

  it("is named when its sign-in is gone by Return control", async () => {
    const { browsers, signIns, handle, kept } = await signedInThrough();
    kept.cookies.cookies = kept.cookies.cookies.filter((one) => one.value !== "account");
    const answer = await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: true }],
    });
    expect(listed(signIns)).toEqual([["club.example", true]]);
    expect(answer).toMatchObject({ ok: true, warning: expect.stringContaining("account.example") });
  });

  it("opens its own pages in a kept browser only as its own rule lets it", async () => {
    const { browsers, browser, handle } = await signedInThrough();
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: true }],
    });
    await browser.navigate({ url: CONSOLE });
    expect(browsers.fact("t1")).toMatchObject({ kept: true, url: CONSOLE });
  });

  it("stays signed out under Ask me each time, though the site's sign-in passed through it", async () => {
    const { browsers, browser, handle } = await signedInThrough();
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: false }],
    });
    await browser.navigate({ url: "https://login.account.example/authorize" });
    expect(browsers.fact("t1")).not.toHaveProperty("kept");
  });

  it("stays signed in when the site signed in to through it is removed", async () => {
    const { browsers, signIns, handle, kept } = await signedInThrough();
    await browsers.returnControl("t1", handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: true }],
    });
    await browsers.removeSavedSignIn("club.example");
    expect(listed(signIns)).toEqual([["account.example", true]]);
    expect(kept.cookies.cookies.map((one) => one.value)).toContain("account");
    expect(kept.cookies.cookies.map((one) => one.value)).not.toContain("club");
  });
});

describe("an account beside what the list already holds", () => {
  const asks = { automatic: false };

  it("starts at Ask me each time when the wider name would fold in an entry that asks", async () => {
    const h = await signedInThrough();
    h.signIns.record("www.club.example", asks);
    h.signIns.record("login.account.example", asks);
    h.kept.cookies.cookies.push({ ...cookie("club.example", "wide", false), name: "wide" });
    await h.page.load("https://www.club.example/");
    expect(h.browsers.fact("t1")).toMatchObject({
      keepAs: "club.example",
      rule: "ask",
      accounts: [{ site: "account.example", rule: "ask" }],
    });
  });

  it("stays signed in when a removed sign-in passed through a name above it", async () => {
    const h = await signedInThrough();
    await h.browsers.returnControl("t1", h.handle, { site: "club.example", automatic: true });
    h.signIns.record("club.example", { automatic: true, via: ["account.example"] });
    h.signIns.record("login.account.example", { automatic: true });
    h.kept.cookies.cookies.push(cookie("login.account.example", "narrow"));
    await h.browsers.removeSavedSignIn("club.example");
    const values = h.kept.cookies.cookies.map((one) => one.value);
    expect(values).toContain("narrow");
    expect(values).not.toContain("club");
  });

  it("is not loaded under Ask me each time when the empty context cannot open", async () => {
    let refuse = false;
    const h = await signedInThrough({ refuseOpen: () => refuse });
    await h.browsers.returnControl("t1", h.handle, {
      site: "club.example",
      automatic: true,
      accounts: [{ site: "account.example", automatic: false }],
    });
    refuse = true;
    // The page the club's sign-in passed through, which the profile itself would let load.
    await h.browser.navigate({ url: "https://login.account.example/authorize" });
    expect(h.browsers.fact("t1")).toMatchObject({ url: CLUB });
  });
});

describe("a page Infinitary refused after a kept sign-in", () => {
  /** A browser lent the club's sign-in, which its page then left for a site it may not use. */
  async function refused(options: Parameters<typeof signedInThrough>[0] = {}) {
    const h = await signedInThrough(options);
    await h.browsers.returnControl("t1", h.handle, { site: "club.example", automatic: true });
    await h.browser.navigate({ url: "https://elsewhere.example/" });
    return h;
  }

  it("does not mark the sign-in as failed", async () => {
    const { browsers, signIns } = await refused();
    expect(browsers.markSavedSignInFailed("t1", "club.example")).toBe("blocked");
    expect(signIns.get("club.example")?.failedAt).toBeUndefined();
  });

  it("lets the sign-in the captain then makes with Take control stay", async () => {
    const { browsers, handle } = await refused();
    await browsers.takeControl("t1", handle);
    expect(browsers.fact("t1")).toMatchObject({ control: "captain", kept: true });
  });

  it("goes back into the kept profile from the page the refused one led to", async () => {
    const { browsers, browser, handle, pages } = await refused();
    await browser.navigate({ url: "https://elsewhere.example/again" });
    await (pages.at(-1) as FakePage).load("https://sso.example/");
    await browsers.takeControl("t1", handle);
    expect(browsers.fact("t1")).toMatchObject({ url: "https://sso.example/", kept: true });
  });

  it("leaves a site the crewmate opened since as it is at Take control", async () => {
    const { browsers, browser, signIns, handle, pages } = await refused();
    await browser.navigate({ url: "https://shop.example/cart" });
    const shop = pages.at(-1);
    await browsers.takeControl("t1", handle);
    expect(browsers.fact("t1")).toMatchObject({
      control: "captain",
      url: "https://shop.example/cart",
    });
    expect(browsers.fact("t1")).not.toHaveProperty("kept");
    expect(pages.at(-1)).toBe(shop);
    // The kept sign-in was still never tried there.
    await browsers.returnControl("t1", handle);
    expect(browsers.markSavedSignInFailed("t1", "club.example")).toBe("blocked");
    expect(signIns.get("club.example")?.failedAt).toBeUndefined();
  });

  it("leaves a page that had to leave the person's own Chrome as it is at Take control", async () => {
    let uses = false;
    const asksFirst: string[] = [];
    const { browsers, browser, handle, pages } = await refused({
      ownChrome: {
        uses: () => uses,
        asksFirst: () => asksFirst,
        allowed: () => false,
        title: (taskId) => taskId,
      },
    });
    uses = true;
    await browser.navigate({ url: "https://shop.example/cart" });
    expect(browsers.fact("t1")).toMatchObject({ chrome: { state: "in" } });
    asksFirst.push("shop.example");
    await browsers.ownChromeChanged();
    expect(browsers.fact("t1")).not.toMatchObject({ chrome: { state: "in" } });
    const shop = pages.at(-1);
    await browsers.takeControl("t1", handle);
    expect(browsers.fact("t1")).toMatchObject({
      control: "captain",
      url: "https://shop.example/cart",
    });
    expect(browsers.fact("t1")).not.toHaveProperty("kept");
    expect(pages.at(-1)).toBe(shop);
  });

  it("leaves the page as it is when the captain takes it a second time", async () => {
    const { browsers, handle, pages } = await refused();
    await browsers.requestHelp("t1", {
      site: "elsewhere.example",
      reason: "Check the form",
      after: "send it",
    });
    await browsers.takeControl("t1", handle);
    await browsers.returnControl("t1", handle);
    const form = pages.at(-1);
    await browsers.takeControl("t1", handle);
    expect(browsers.fact("t1")).not.toHaveProperty("kept");
    expect(pages.at(-1)).toBe(form);
  });
});

/**
 * The rule: a crewmate's own open of a page of a listed account loads signed in
 * only when that account's own rule is Use it without asking, whatever the rule
 * of the site signed in to through it and whatever the task opened before.
 */
describe("bounded check: every order of up to three opens, under every pair of rules", () => {
  const LOGIN = "https://login.account.example/authorize";
  const ELSEWHERE = "https://elsewhere.example/";
  const PLACES = [CLUB, LOGIN, CONSOLE, ELSEWHERE];
  const orders = [1, 2, 3].flatMap((length) =>
    Array.from({ length: PLACES.length ** length }, (_, at) =>
      Array.from(
        { length },
        (_, step) => PLACES[Math.floor(at / PLACES.length ** step) % PLACES.length] as string,
      ),
    ),
  );
  const cases = [true, false].flatMap((club) =>
    [true, false, undefined].flatMap((account) =>
      (["the browser handed back", "a later task's browser"] as const).map((from) => ({
        from,
        club,
        account,
      })),
    ),
  );

  it.each(cases)(
    "$from, club without asking: $club, account without asking: $account",
    async ({ from, club, account }) => {
      const later = from === "a later task's browser";
      for (const order of orders) {
        const h = await signedInThrough();
        await h.browsers.returnControl("t1", h.handle, {
          site: "club.example",
          automatic: club,
          ...(account === undefined
            ? {}
            : { accounts: [{ site: "account.example", automatic: account }] }),
        });
        const taskId = later ? "t2" : "t1";
        const browser = h.browsers.forTask(taskId);
        for (const [step, url] of order.entries()) {
          // An account with no entry leaves its sign-in page to the club's entry, which passed through it.
          if (url === LOGIN && account === undefined) break;
          await browser.navigate({ url });
          const signedIn = {
            // The browser handed back was given the club by the sign-in itself.
            [CLUB]: !later || club,
            [LOGIN]: account === true,
            [CONSOLE]: account === true,
            [ELSEWHERE]: false,
          }[url];
          const fact = h.browsers.fact(taskId);
          expect(
            { url: fact?.state === "open" && fact.url, signedIn: fact && "kept" in fact },
            order.slice(0, step + 1).join(" then "),
          ).toEqual({ url, signedIn });
        }
      }
    },
  );
});
