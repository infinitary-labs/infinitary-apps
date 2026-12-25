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
/** In the page's title, its text, its button, its dialog and its error, and nowhere else. */
const SHOWN = "violet";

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
  // The real page reports its new document as a reload commits one.
  page.reload = async () => {
    page.opened.onNavigated(page.current);
    return { ok: true };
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

/** A step: `says` when a hidden page's answer must say it is hidden, `loads` when it loads a new document. */
type Step = {
  name: string;
  run: (held: Held) => Promise<unknown> | unknown;
  says?: true;
  loads?: true;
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
      page.opened.onNavigated(page.current, true);
    },
  },
  { name: "dialog", run: ({ page }) => page.dialog("alert", `Save ${SHOWN} now`).answer },
  { name: "error", run: ({ page }) => page.opened.onPageError(`Lost ${SHOWN}`) },
  { name: "reload", run: ({ browser }) => browser.navigate({ go: "reload" }), loads: true },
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
 * whatever the page does meanwhile.
 */
async function check(steps: readonly Step[]): Promise<void> {
  const held = await returned();
  let hidden = true;
  for (const [at, step] of steps.entries()) {
    const told = await step.run(held);
    if (step.loads) hidden = false;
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
    // Every sequence of 1 to 3 of the 14 steps: 14 + 196 + 2,744.
    expect(checked).toBe(2_954);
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
