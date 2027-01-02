import type { TaskBrowserHandle } from "@shared/taskBrowser";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type FakePage,
  flush,
  harness,
  openPopup,
} from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { WebSignIns } from "./webSignIns";

/**
 * The rule (docs/task-browser.md, "Where the browser came from"): a request
 * card offers a kept sign-in only when it covers both the page the browser is
 * on and the site the browser came from.
 *
 * Every set of these kept sign-ins, with every site and way a browser comes
 * to one shared sign-in page, runs on the real store and browsers. What each
 * sign-in covers is written out here, never asked of the code.
 */

const LOGIN = "login.idp.example";
/** A second page of the sign-in service, which some sign-ins pass through first. */
const HOP = "start.hop.example";

const KEPT = {
  "reports.example": { via: [LOGIN], covers: ["reports", "login"] },
  "forum.example": { via: [HOP, LOGIN], covers: ["forum", "hop", "login"] },
  "idp.example": { via: [LOGIN], covers: ["login"] },
} as const;
type Kept = keyof typeof KEPT;

const SOURCES = {
  reports: "https://app.reports.example/home",
  forum: "https://forum.example/ask",
  elsewhere: "https://elsewhere.example/",
} as const;
type Source = keyof typeof SOURCES;

type Harness = ReturnType<typeof harness>;
/** The page shows `url`, once each address of `sentThrough` redirected its load on. */
const go = (h: Harness, url: string, sentThrough?: string[]) => {
  const page = h.pages.at(-1) as FakePage;
  page.current = url;
  page.opened.onNavigated(url, undefined, sentThrough);
};
const login = `https://${LOGIN}/authorize?state=x`;
const open = (h: Harness, url: string) => h.browsers.forTask("t1").navigate({ url });

const REPORTS_COOKIE: HostCookie = {
  name: "sid",
  value: "1",
  domain: "reports.example",
  path: "/",
  hostOnly: true,
  secure: true,
  httpOnly: true,
  sameSite: "lax",
};

/** Back or Forward in the page's history, which lands on `url`. */
const travel = async (h: Harness, direction: "back" | "forward", url: string) => {
  const page = h.pages.at(-1) as FakePage;
  page.history = async () => {
    go(h, url);
    return { ok: true };
  };
  await h.browsers.forTask("t1").navigate({ go: direction });
};

/** How a browser comes from a site to the shared page; `hop` when it passes the service's first page. */
const WAYS: Record<string, { hop?: true; run: (h: Harness, from: string) => Promise<void> }> = {
  "the page moves on": {
    run: async (h, from) => {
      await open(h, from);
      go(h, login);
    },
  },
  "the site answers with a redirect and shows nothing": {
    run: async (h, from) => {
      await open(h, "https://start.example/");
      const page = h.pages.at(-1) as FakePage;
      page.load = async () => {
        go(h, login);
        return { ok: true };
      };
      await open(h, from);
    },
  },
  "a link to the site, which redirects at once": {
    run: async (h, from) => {
      await open(h, "https://start.example/");
      go(h, login, [from]);
    },
  },
  "redirected through the service's first page": {
    hop: true,
    run: async (h, from) => {
      await open(h, from);
      go(h, login, [`https://${HOP}/`]);
    },
  },
  "a window the page opens": {
    run: async (h, from) => {
      await open(h, from);
      openPopup(h.pages.at(-1) as FakePage, login);
    },
  },
  "through the service's first page": {
    hop: true,
    run: async (h, from) => {
      await open(h, from);
      go(h, `https://${HOP}/`);
      go(h, login);
    },
  },
  "after another site, whose sign-in was left": {
    run: async (h, from) => {
      await open(h, "https://before.example/");
      go(h, from);
      go(h, login);
      go(h, from);
      go(h, login);
    },
  },
  "on the shared page again, from another site this time": {
    run: async (h, from) => {
      await open(h, "https://start.example/");
      go(h, login);
      go(h, from);
      go(h, login);
    },
  },
  "Back to the site, and Forward": {
    run: async (h, from) => {
      await open(h, from);
      go(h, login);
      await travel(h, "back", from);
      await travel(h, "forward", login);
    },
  },
  "Back after going to the site again": {
    run: async (h, from) => {
      await open(h, from);
      go(h, login);
      go(h, from);
      await travel(h, "back", login);
    },
  },
  "the site's own script sends it on while it loads": {
    run: async (h, from) => {
      await open(h, "https://start.example/");
      const page = h.pages.at(-1) as FakePage;
      page.load = async (url) => {
        go(h, url);
        return { ok: false, code: "ERR_ABORTED" };
      };
      await open(h, from);
      go(h, login);
    },
  },
  "the site opened only on a second try": {
    run: async (h, from) => {
      await open(h, "https://start.example/");
      const page = h.pages.at(-1) as FakePage;
      page.load = async (url) => {
        page.current = url;
        return { ok: false, code: "ERR_CONNECTION_REFUSED" };
      };
      await open(h, from);
      go(h, login);
    },
  },
  "an open there left the page where it was": {
    run: async (h, from) => {
      await open(h, from);
      go(h, login);
      const page = h.pages.at(-1) as FakePage;
      page.load = async () => ({ ok: false, code: "ERR_ABORTED" });
      await open(h, "https://start.example/terms.pdf");
    },
  },
};

const sets = Array.from({ length: 2 ** Object.keys(KEPT).length }, (_, bits) =>
  (Object.keys(KEPT) as Kept[]).filter((_name, at) => bits & (1 << at)),
);
const cases = sets.flatMap((kept) =>
  (Object.keys(SOURCES) as Source[]).flatMap((source) =>
    Object.entries(WAYS).map(([way, { hop, run }]) => ({
      kept,
      names: kept.join(" and ") || "nothing",
      source,
      way,
      run,
      needs: ["login", source, ...(hop ? ["hop"] : [])],
    })),
  ),
);

const keeping = (kept: readonly Kept[]) => {
  const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
  for (const site of kept) signIns.record(site, { automatic: false, via: KEPT[site].via });
  return harness({ signIns });
};
const factOf = (h: Harness) => {
  const fact = h.browsers.fact("t1");
  if (fact?.state !== "open") throw new Error("the browser stays open");
  return fact;
};

describe("a kept sign-in is offered only where it covers the page and where the browser came from", () => {
  it.each(cases)("bounded check: $names kept, from $source, $way", async (one) => {
    const h = keeping(one.kept);
    await one.run(h, SOURCES[one.source]);
    const fact = factOf(h);
    expect(fact.site).toBe(LOGIN);
    const covering = one.kept.filter((site) =>
      one.needs.every((need) => (KEPT[site].covers as readonly string[]).includes(need)),
    );
    expect(fact.offer?.site).toBe(covering[0]);
    expect(covering.length).toBeLessThan(2);
    // Said only when a sign-in kept for the page was left out.
    expect(fact.withheld !== undefined).toBe(one.kept.length > 0 && covering.length === 0);

    // The card's click is held to the same rule, whatever its button named.
    const asked = await h.browsers.requestHelp("t1", {
      site: LOGIN,
      reason: "The page needs your sign-in",
      after: "read the page",
    });
    if (!asked.ok) throw new Error(asked.text);
    for (const site of one.kept.filter((name) => !covering.includes(name)))
      expect(await h.browsers.grantSavedSignIn("t1", asked.handle, site)).toMatchObject({
        ok: false,
      });
    const unnamed = await h.browsers.grantSavedSignIn("t1", asked.handle);
    expect(unnamed.ok).toBe(covering.length > 0);
  });

  it("leaves the page alone to decide when where it came from is unknown", async () => {
    const h = keeping(["reports.example"]);
    await open(h, SOURCES.forum);
    await open(h, login);
    expect(factOf(h).offer?.site).toBe("reports.example");
  });

  it("leaves the page alone to decide after Back or Forward past an address opened since", async () => {
    const h = keeping(["reports.example"]);
    await open(h, SOURCES.elsewhere);
    go(h, login);
    await open(h, SOURCES.forum);
    await travel(h, "back", login);
    expect(factOf(h).offer?.site).toBe("reports.example");
    await open(h, login);
    await travel(h, "back", SOURCES.forum);
    await travel(h, "forward", login);
    expect(factOf(h).offer?.site).toBe("reports.example");
  });

  it.each([
    ["its site sent it on to the shared page", "forum", [], undefined],
    ["a link to another site redirected there", "reports", [SOURCES.forum], undefined],
    ["a link to the kept site redirected there", "forum", [SOURCES.reports], "reports.example"],
    ["the person took its tab there", "forum", undefined, "reports.example"],
  ] as const)(
    "knows where a page that left the person's own Chrome came from only where it was told: %s",
    async (_, from, sentThrough, offered) => {
      const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
      signIns.record("reports.example", { automatic: false, via: [LOGIN] });
      const h = harness({
        signIns,
        ownChrome: {
          uses: () => true,
          asksFirst: () => [LOGIN],
          allowed: () => false,
          title: (taskId) => taskId,
        },
      });
      await open(h, SOURCES[from]);
      const tab = h.pages.at(-1) as FakePage;
      expect(tab.inOwnChrome).toBeDefined();
      expect(factOf(h)).not.toHaveProperty("offer");
      if (!sentThrough) {
        const { session, generation } = factOf(h) as TaskBrowserHandle;
        await h.browsers.takeControl("t1", { session, generation });
        tab.current = login;
        await h.browsers.returnControl("t1", { session, generation });
      } else expect(tab.opened.allow({ url: login, topLevel: true, sentThrough })).toBe(false);
      for (let turn = 0; turn < 12; turn += 1) await flush();
      expect(h.pages.at(-1)?.inOwnChrome).toBeUndefined();
      expect(factOf(h).site).toBe(LOGIN);
      expect(factOf(h).offer?.site).toBe(offered);
      expect(factOf(h).withheld).toEqual(offered ? undefined : { from: "forum.example" });
    },
  );

  it("offers a sign-in kept for a name under the site it came from, which its grant opens", async () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    signIns.record("app.reports.example", { automatic: false, via: [LOGIN] });
    const h = harness({ signIns });
    await open(h, "https://reports.example/");
    go(h, login);
    expect(factOf(h).offer?.site).toBe("app.reports.example");
  });

  /** A crewmate's browser goes from reports to the shared page through `over`; the captain signs in and returns it on reports. */
  const crossAndSignIn = async (h: Harness, over: string, captainOver = false) => {
    const from = "https://reports.example/home";
    await open(h, from);
    go(h, over);
    go(h, login);
    const asked = await h.browsers.requestHelp("t1", {
      site: LOGIN,
      reason: "The page needs your sign-in",
      after: "read the page",
      signIn: true,
    });
    if (!asked.ok) throw new Error(asked.text);
    await h.browsers.takeControl("t1", asked.handle);
    if (captainOver) go(h, over);
    go(h, from);
    h.kept.cookies.cookies = [REPORTS_COOKIE];
    await h.browsers.returnControl("t1", asked.handle, { site: "reports.example" });
    h.browsers.closeTask("t1");
  };
  const keepingIn = () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    const names = () => signIns.records().find((one) => one.site === "reports.example")?.via;
    return { signIns, names, h: harness({ signIns }) };
  };

  it("offers a sign-in kept after its browser crossed another page before the captain took over", async () => {
    const h = keeping([]);
    await crossAndSignIn(h, `https://${HOP}/`);
    await open(h, "https://reports.example/home");
    go(h, `https://${HOP}/`);
    go(h, login);
    expect(factOf(h).offer?.site).toBe("reports.example");
  });

  /** The captain takes the browser over on the page it is on, which, when `already` signed in there, goes to reports at once through those addresses. */
  const takeAndReturn = async (h: Harness, already?: string[]) => {
    const asked = await h.browsers.requestHelp("t1", {
      site: factOf(h).site,
      reason: "The page needs your sign-in",
      after: "read the page",
      signIn: true,
    });
    if (!asked.ok) throw new Error(asked.text);
    if (already) {
      h.pages.push = (...opened) => {
        for (const page of opened) {
          page.load = async () => {
            page.current = "https://reports.example/home";
            page.opened.onNavigated(page.current, undefined, already);
            return { ok: true };
          };
        }
        return Array.prototype.push.apply(h.pages, opened);
      };
    }
    await h.browsers.takeControl("t1", asked.handle);
    h.kept.cookies.cookies = [REPORTS_COOKIE];
    await h.browsers.returnControl("t1", asked.handle, { site: "reports.example" });
    expect(factOf(h).site).toBe("reports.example");
  };

  it.each([
    ["a site", "https://wiki.example/", []],
    [
      "a site whose address redirected first",
      "https://www.wiki.example/",
      ["https://wiki.example/"],
    ],
  ])(
    "names nothing of %s a link led to and back from before the captain took over on the site itself",
    async (_, wiki, through) => {
      const { h, signIns, names } = keepingIn();
      await open(h, "https://reports.example/home");
      go(h, wiki, through);
      go(h, "https://reports.example/home");
      await takeAndReturn(h);
      expect(signIns.records()).toHaveLength(1);
      expect(names()).toBeUndefined();
    },
  );

  it("names a page the site's own address was redirected through and back, so the next task is offered it", async () => {
    const { h, signIns, names } = keepingIn();
    signIns.record("reports.example", { automatic: false });
    const site = "https://reports.example/home";
    await open(h, "https://reports.example/");
    go(h, "https://wiki.example/", ["http://wiki.example/"]);
    go(h, site, ["https://reports.example/", "https://sso.example/check"]);
    expect(factOf(h).withheld).toEqual({ from: "sso.example" });
    await takeAndReturn(h);
    // The page that showed on the way stays out.
    expect(names()).toEqual(["sso.example"]);
    h.browsers.closeTask("t1");
    await open(h, "https://reports.example/");
    go(h, site, ["https://reports.example/", "https://sso.example/check"]);
    expect(factOf(h).offer?.site).toBe("reports.example");
  });

  it("names the page the captain took over on, though it sent them on before showing", async () => {
    const { h, names } = keepingIn();
    await open(h, "https://reports.example/home");
    go(h, login);
    await takeAndReturn(h, []);
    expect(names()).toEqual([LOGIN]);
  });

  it("names the pages a sign-in was redirected through while the captain held it, but never another kept site", async () => {
    const { h, signIns, names } = keepingIn();
    signIns.record("bank.example", { automatic: false });
    await open(h, "https://reports.example/home");
    go(h, login);
    const through = [HOP, "www.bank.example", "www.reports.example"];
    await takeAndReturn(
      h,
      through.map((site) => `https://${site}/`),
    );
    expect(names()).toEqual([LOGIN, HOP]);
  });

  it("signs out a removed site's page another sign-in's browser only crossed", async () => {
    const { h, signIns } = keepingIn();
    signIns.record("bank.example", { automatic: false });
    signIns.record("reports.example", {
      automatic: false,
      crossed: ["www.bank.example", LOGIN],
    });
    signIns.record("forum.example", { automatic: false, via: [LOGIN] });
    const stored = ["www.bank.example", LOGIN].map((site) => `https://${site}`);
    for (const origin of stored) h.kept.store.put(origin, { token: "sam" });
    signIns.shown("www.bank.example", "page");
    signIns.shown(LOGIN, "page");
    expect(await h.browsers.removeSavedSignIn("bank.example")).toEqual({ ok: true });
    expect([...h.kept.store.origins.keys()]).toEqual([`https://${LOGIN}`]);
    // The shared page stays while reports needs it.
    expect(await h.browsers.removeSavedSignIn("forum.example")).toEqual({ ok: true });
    expect([...h.kept.store.origins.keys()]).toEqual([`https://${LOGIN}`]);
  });

  it("leaves another kept site signed in when the removed sign-in only crossed a name above it", async () => {
    const { h, signIns } = keepingIn();
    signIns.record("app.bank.example", { automatic: false });
    signIns.record("reports.example", { automatic: false, crossed: ["bank.example"] });
    const bank = { ...REPORTS_COOKIE, domain: "app.bank.example" };
    h.kept.cookies.cookies = [bank, REPORTS_COOKIE];
    expect(await h.browsers.removeSavedSignIn("reports.example")).toEqual({ ok: true });
    expect(h.kept.cookies.cookies).toEqual([bank]);
  });

  it("names no page crossed before a takeover whose kept profile could not open", async () => {
    const refuse = { open: false };
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    const h = harness({ signIns, refuseOpen: () => refuse.open });
    // Another name of the site: a browser looks for a sign-in to use without asking once for each.
    await open(h, "https://www.reports.example/home");
    go(h, `https://${HOP}/`);
    go(h, login);
    const ask = async () => {
      const asked = await h.browsers.requestHelp("t1", {
        site: h.browsers.fact("t1")?.site ?? "",
        reason: "The page needs your sign-in",
        after: "read the page",
        signIn: true,
      });
      if (!asked.ok) throw new Error(asked.text);
      return asked.handle;
    };
    const first = await ask();
    refuse.open = true;
    await h.browsers.takeControl("t1", first);
    expect(factOf(h).kept).toBeUndefined();
    await h.browsers.returnControl("t1", first);
    refuse.open = false;
    signIns.record("reports.example", { automatic: true });
    await open(h, "https://reports.example/home");
    expect(factOf(h).kept).toBe(true);
    h.kept.cookies.cookies = [REPORTS_COOKIE];
    const second = await ask();
    await h.browsers.takeControl("t1", second);
    await h.browsers.returnControl("t1", second, { site: "reports.example" });
    expect(signIns.get("reports.example")?.via ?? []).not.toContain(HOP);
  });

  it.each(["before", "after"])(
    "never lets a sign-in open another kept site its browser only crossed, kept %s it",
    async (when) => {
      const { h, signIns, names } = keepingIn();
      if (when === "before") signIns.record("bank.example", { automatic: false });
      await crossAndSignIn(h, "https://www.bank.example/");
      if (when === "after") {
        expect(names()).toContain("www.bank.example");
        signIns.record("bank.example", { automatic: false });
      }
      expect(names()).toEqual([LOGIN]);
      // Signing in again keeps it out, until the captain goes there.
      await crossAndSignIn(h, "https://www.bank.example/");
      expect(names()).toEqual([LOGIN]);
      await crossAndSignIn(h, "https://www.bank.example/", true);
      expect(names()).toContain("www.bank.example");
    },
  );

  it("names the site it came from, but never one only the captain opened", async () => {
    const h = keeping(["reports.example"]);
    await open(h, SOURCES.forum);
    go(h, login);
    expect(factOf(h).withheld).toEqual({ from: "forum.example" });
    const asked = await h.browsers.requestHelp("t1", {
      site: LOGIN,
      reason: "The page needs your sign-in",
      after: "read the page",
    });
    if (!asked.ok) throw new Error(asked.text);
    await h.browsers.takeControl("t1", asked.handle);
    go(h, "https://private.example/");
    go(h, "https://login.idp.example/again");
    await h.browsers.returnControl("t1", asked.handle);
    expect(factOf(h).withheld).toEqual({});

    await h.browsers.requestHelp("t1", {
      site: LOGIN,
      reason: "The page needs your sign-in",
      after: "read the page",
    });
    await h.browsers.takeControl("t1", asked.handle);
    await h.browsers.captainInput("t1", { kind: "open", url: "https://private.example/" });
    go(h, login);
    await h.browsers.returnControl("t1", asked.handle);
    expect(factOf(h).withheld).toEqual({});
  });
});
