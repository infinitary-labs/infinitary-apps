import { describe, expect, it } from "vitest";
import {
  type FakePage,
  formNodes,
  harness,
  openPopup,
} from "../../../tests/helpers/taskBrowserStandIn";
import { type BrowserAnswer, HIDDEN_PAGE_WORDS } from "./crewmateCommands";

/**
 * Hiding the page at Return control (docs/task-browser.md, "Hiding the
 * page"), against the stand-in host. Intent: piece 2 of INF-4121's approved
 * plan - "Ticked, the crewmate reads nothing of that page until it reloads it
 * or goes to another page", and unticked nothing changes. The page's words
 * are ordinary ones, which no rule for keys hides, so only the tick can.
 */

const PAGE = "http://localhost:5173/tokens";
const OTHER = "http://localhost:5173/list";
/** In the page's title, its text, its button, its dialog and its error, and nowhere else. */
const SHOWN = "violet";
/** What a page itself says in a dialog or an error: the other page has a word of its own. */
const wordOf = (page: FakePage) => (page.current === OTHER ? "amber" : SHOWN);

/** The page the captain ticked, returned to its crewmate; without `hidePage`, returned as ever. */
async function returned(hidePage = true) {
  const h = harness();
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: PAGE });
  const page = h.pages[0] as FakePage;
  page.pageTitle = `Backup words ${SHOWN} harbor`;
  page.nodeList = formNodes().map((node) =>
    node.role === "heading" || node.role === "button"
      ? { ...node, name: `Use ${SHOWN} harbor` }
      : node,
  );
  // Its documents as Chrome names them: back brings one back whole, with the name it had.
  const documents = [{ url: PAGE, document: "first" }];
  let made = 0;
  const shows = () => {
    const { url, document } = documents.at(-1) as (typeof documents)[number];
    page.current = url;
    page.opened.onNavigated(url, { document });
    return { ok: true as const };
  };
  shows();
  page.load = async (url) => {
    documents.push({ url, document: `new ${++made}` });
    return shows();
  };
  page.reload = async () => {
    documents.splice(-1, 1, { url: page.current, document: `new ${++made}` });
    return shows();
  };
  page.history = async () => {
    if (documents.length < 2) return { ok: false, code: "no-history" };
    documents.pop();
    return shows();
  };
  const handle = { session: h.browsers.session, generation: 1 };
  const giveBack = async (hide: boolean) => {
    expect(await h.browsers.takeControl("t1", handle)).toEqual({ ok: true });
    expect(await h.browsers.returnControl("t1", handle, hide ? { hidePage: true } : {})).toEqual({
      ok: true,
    });
  };
  await giveBack(hidePage);
  return { ...h, browser, page, giveBack };
}

type Held = Awaited<ReturnType<typeof returned>>;

/** A step: `says` when a hidden page's answer must say it is hidden, `goes` when it moves to a document. */
type Step = {
  name: string;
  run: (held: Held) => Promise<unknown> | unknown;
  says?: true;
  goes?: "opens" | "back" | "reloads";
};

const STEPS: readonly Step[] = [
  { name: "read", run: ({ browser }) => browser.inspect({}), says: true },
  { name: "read all", run: ({ browser }) => browser.inspect({ full: true }), says: true },
  { name: "find", run: ({ browser }) => browser.inspect({ find: "harbor" }), says: true },
  { name: "wait", run: ({ browser }) => browser.inspect({ waitFor: "harbor" }), says: true },
  { name: "passage", run: ({ browser }) => browser.inspect({ ref: "g2:e3" }) },
  { name: "console", run: ({ browser }) => browser.inspect({ show: "console" }) },
  { name: "pages", run: ({ browser }) => browser.pages() },
  { name: "picture", run: ({ browser }) => browser.capture({ reason: "the record" }), says: true },
  { name: "press", run: ({ browser }) => browser.act({ action: "press", key: "Tab" }), says: true },
  {
    name: "click",
    run: ({ browser }) => browser.act({ action: "click", ref: "g2:e3" }),
    says: true,
  },
  // The page's own doings between commands, which the next answer may tell.
  {
    name: "moves within the document",
    run: ({ page }) => {
      page.current = `${PAGE}#${page.effects.length}`;
      page.opened.onNavigated(page.current, { sameDocument: true });
    },
  },
  { name: "dialog", run: ({ page }) => page.dialog("alert", `Save ${wordOf(page)} now`).answer },
  { name: "error", run: ({ page }) => page.opened.onPageError(`Lost ${wordOf(page)}`) },
  { name: "reload", run: ({ browser }) => browser.navigate({ go: "reload" }), goes: "reloads" },
  { name: "open", run: ({ browser }) => browser.navigate({ url: OTHER }), goes: "opens" },
  {
    name: "back",
    run: ({ browser }) => browser.navigate({ go: "back" }),
    says: true,
    goes: "back",
  },
];
const BOUND = 3;

function* sequences(length: number): Generator<Step[]> {
  if (length === 0) return;
  for (const step of STEPS) {
    yield [step];
    for (const rest of sequences(length - 1)) yield [step, ...rest];
  }
}

/**
 * Formal verification, bounded check. The rule: once the captain returns
 * control with the page hidden, nothing the page says reaches the crewmate
 * until the page loads a new document, whatever the crewmate runs and
 * whatever the page does meanwhile; going back to the document the captain
 * hid loads no new one.
 */
async function check(steps: readonly Step[]): Promise<void> {
  const held = await returned();
  // Whether each document of the page's history is the one the captain hid.
  const history = [true];
  let hidden = true;
  for (const [at, step] of steps.entries()) {
    const told = await step.run(held);
    if (step.goes === "opens") history.push(false);
    if (step.goes === "reloads") history[history.length - 1] = false;
    if (step.goes === "back" && history.length > 1) history.pop();
    hidden = history.at(-1) === true;
    if (!hidden) continue;
    const where = steps.slice(0, at + 1).map((each) => each.name);
    expect(JSON.stringify(told ?? ""), where.join(", ")).not.toContain(SHOWN);
    if (step.says) {
      expect((told as BrowserAnswer).text, where.join(", ")).toContain(HIDDEN_PAGE_WORDS);
    }
  }
  // A page that loaded again reads as it did, so the check cannot pass by hiding for good.
  expect((await held.browser.inspect({})).text.includes(SHOWN)).toBe(!hidden);
}

describe("a page the captain hid at Return control", () => {
  it(`says nothing of itself in every sequence of up to ${BOUND} steps, until it loads again`, async () => {
    let checked = 0;
    for (const steps of sequences(BOUND)) {
      await check(steps);
      checked += 1;
    }
    // Every sequence of 1 to 3 of the 16 steps: 16 + 256 + 4,096.
    expect(checked).toBe(4_368);
  }, 120_000);

  it("opens the crewmate's fresh look with the captain's choice, never as a look at the page", async () => {
    const { browser, browsers, page } = await returned();
    // A mark the captain makes on it with Point at leaves with no name from it.
    expect(await browsers.places("t1")).toEqual({ ok: false });
    const effects = page.effects.length;
    expect((await browser.inspect({})).text.split("\n")).toEqual([
      `Page: ${PAGE}`,
      "refs: none",
      "did: Did not read the page.",
      "The captain returned control of this browser, and refs from before are gone.",
      "The captain kept this page from you when returning control. Open the page you need, go back, or reload it.",
    ]);
    // Nothing was pressed on a page the crewmate cannot see.
    await browser.act({ action: "press", key: "Enter" });
    expect(page.effects.slice(effects)).toEqual([]);
  });

  // The independent review's finding: the captain's row said "fresh look at
  // the page" though the crewmate was shown nothing.
  it("tells the captain the crewmate did not read it, until it reads the page loaded again", async () => {
    const { browser, browsers } = await returned();
    expect(browsers.fact("t1")).toMatchObject({ did: "did not read the page" });
    await browser.inspect({ find: "harbor" });
    expect(browsers.fact("t1")).toMatchObject({ did: "did not read the page" });
    await browser.navigate({ go: "reload" });
    await browser.inspect({});
    expect(browsers.fact("t1")).toMatchObject({ did: "read the page" });
  });

  // The independent review's finding, seen in an installed Chrome: back
  // brings the hidden document itself back, and Chrome says the load stopped
  // before it says which document that is.
  it("stays hidden when back brings it back whole, heard only once the page is being read", async () => {
    const { browser, page } = await returned();
    expect((await browser.navigate({ url: OTHER })).text).toContain(`Use ${SHOWN} harbor`);
    const nodes = page.nodes;
    page.history = async () => {
      page.nodes = async () => {
        page.current = PAGE;
        page.opened.onNavigated(PAGE, { document: "first" });
        page.nodes = nodes;
        return nodes();
      };
      return { ok: true };
    };
    const back = (await browser.navigate({ go: "back" })).text;
    expect(back).toContain(HIDDEN_PAGE_WORDS);
    expect(back).not.toContain(SHOWN);
  });

  it("reads another page the crewmate opens, and one it goes back to", async () => {
    const opened = await returned();
    expect((await opened.browser.navigate({ url: "http://localhost:5173/list" })).text).toContain(
      `Use ${SHOWN} harbor`,
    );
    const back = await returned();
    back.page.history = async () => {
      back.page.current = "http://localhost:5173/list";
      back.page.opened.onNavigated(back.page.current);
      return { ok: true };
    };
    expect((await back.browser.navigate({ go: "back" })).text).toContain(`Use ${SHOWN} harbor`);
  });

  it("hides every page the browser holds, and a new document ends it on that page alone", async () => {
    const { browser, page, giveBack } = await returned(false);
    const second = openPopup(page, "http://localhost:5173/second") as FakePage;
    second.pageTitle = `Second ${SHOWN} page`;
    await giveBack(true);
    expect(JSON.stringify(await browser.inspect({}))).not.toContain(SHOWN);
    expect((await browser.navigate({ page: 1 })).text).toContain(HIDDEN_PAGE_WORDS);
    const loaded = await browser.navigate({ go: "reload" });
    expect(loaded.text).toContain(`Use ${SHOWN} harbor`);
    // The page left alone keeps its title out of the line naming it.
    expect(loaded.text).not.toContain("Second");
    expect((await browser.navigate({ page: 2 })).text).toContain(HIDDEN_PAGE_WORDS);
  });

  it("hides nothing when the captain leaves it unticked, a later return included", async () => {
    const { browser, browsers, giveBack } = await returned(false);
    expect((await browser.inspect({})).text).toContain(`Use ${SHOWN} harbor`);
    await giveBack(true);
    expect((await browser.inspect({})).text).toContain(HIDDEN_PAGE_WORDS);
    await giveBack(false);
    expect((await browser.inspect({})).text).toContain(`Use ${SHOWN} harbor`);
    expect(browsers.fact("t1")).not.toHaveProperty("canHide");
  });
});
