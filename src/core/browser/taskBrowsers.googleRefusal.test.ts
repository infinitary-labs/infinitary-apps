import type { HostBrowserEngine } from "@core/host";
import { googleRefusedWords } from "@shared/taskBrowser";
import { describe, expect, it } from "vitest";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";

/**
 * Google's refusal of a sign-in in the built-in engine (docs/task-browser.md,
 * "Google's sign-in"), against the stand-in host. Outside request #1047: a
 * person who took control of a task's browser to sign in to Google met
 * Google's "This browser or app may not be secure" page, and the step stayed
 * blocked with nothing from Infinitary saying why or what to do. INF-12544
 * reproduced it on the built-in engine only; Google accepts the installed
 * Google Chrome. Outside issue #2122's check met the same
 * refusal in a headless Chrome. The addresses are the ones Google served in that run.
 */

const SIGN_IN =
  "https://accounts.google.com/v3/signin/identifier?flowName=GlifWebSignIn&flowEntry=ServiceLogin&dsh=S-1440991824:1797096864123046";
const REJECTED =
  "https://accounts.google.com/v3/signin/rejected?dsh=S-1440991824%3A1797096864123046&flowName=GlifWebSignIn&flowEntry=ServiceLogin";
const BUILT_IN: HostBrowserEngine = { kind: "built-in", fallback: "not-installed" };
const CHROME: HostBrowserEngine = { kind: "chrome", version: "158.0.8127.108" };

async function held(engine: HostBrowserEngine) {
  const h = harness({ engine });
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: SIGN_IN });
  const page = h.pages[0] as FakePage;
  const handle = { session: h.browsers.session, generation: 1 };
  expect(await h.browsers.takeControl("t1", handle)).toEqual({ ok: true });
  return { ...h, browser, page, handle };
}

/** The captain's address step, which Google answers with its refusal page. */
function googleAnswers(page: FakePage, url: string): void {
  page.current = url;
  page.opened.onNavigated(url);
}

describe("Google's refusal of a sign-in in a task's browser", () => {
  it("marks the captain's view once Google refuses, never on its sign-in page", async () => {
    const { browsers, page } = await held(BUILT_IN);
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
    googleAnswers(page, REJECTED);
    expect(browsers.fact("t1")).toMatchObject({ googleRefused: true, control: "captain" });
  });

  it("goes once the page moves on", async () => {
    const { browsers, page } = await held(BUILT_IN);
    googleAnswers(page, REJECTED);
    googleAnswers(page, SIGN_IN);
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
  });

  it("tells the crewmate's first look after the return why, and that Chrome is the way", async () => {
    const { browsers, browser, page, handle } = await held(BUILT_IN);
    googleAnswers(page, REJECTED);
    expect(await browsers.returnControl("t1", handle)).toEqual({ ok: true });
    expect(browsers.fact("t1")).toMatchObject({ googleRefused: true });
    const look = (await browser.inspect({})).text;
    expect(look).toContain(
      "This page is Google's refusal of the sign-in: Google refuses browsers built into apps",
    );
    expect(look).toContain("Asking the captain to sign in again in this browser cannot help.");
    expect(look).toContain("installing or updating Google Chrome");
  });

  it("tells the crewmate that a hidden Chrome is refused too, and that Hide task browsers is the way", async () => {
    const { browsers, browser, page, handle } = await held({
      kind: "chrome",
      version: "158.0.8127.108",
      hidden: true,
    });
    googleAnswers(page, REJECTED);
    await browsers.returnControl("t1", handle);
    const look = (await browser.inspect({})).text;
    expect(look).toContain("Asking the captain to sign in again in this browser cannot help.");
    expect(look).toContain("turning off Hide task browsers in Settings, Integrations");
    // The maintainers' review of #3121: a new browser beside one still open joins its hidden Chrome.
    expect(look).toContain("while any other hidden one is still open");
    expect(look).toContain("every hidden task browser there has closed, other tasks' included");
    expect(look).not.toContain("installing or updating Google Chrome");
  });

  // The maintainers' review of #3121: the person who holds the refused page was told nothing.
  it("tells the person who holds a hidden Chrome's refused page that Hide task browsers is the way", async () => {
    const { browsers, page } = await held({
      kind: "chrome",
      version: "158.0.8127.108",
      hidden: true,
    });
    googleAnswers(page, REJECTED);
    const fact = browsers.fact("t1");
    if (fact?.state !== "open") throw new Error("the browser closed");
    const line = googleRefusedWords(fact, "captain");
    expect(line).toContain("Turn off Hide task browsers, then return control.");
    expect(line).not.toContain("Install Google Chrome");
    // An older view reads only this field, and would say to install Chrome.
    expect(fact).not.toHaveProperty("googleRefused");
    googleAnswers(page, SIGN_IN);
    const moved = browsers.fact("t1");
    expect(moved?.state === "open" && googleRefusedWords(moved, "captain")).toBeUndefined();
  });

  it("says nothing in an installed Google Chrome, which Google accepts", async () => {
    const { browsers, browser, page, handle } = await held(CHROME);
    googleAnswers(page, REJECTED);
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefusedHidden");
    await browsers.returnControl("t1", handle);
    expect((await browser.inspect({})).text).not.toContain("Google's refusal");
  });

  it("says nothing for another site's page at the same path", async () => {
    const { browsers, page } = await held(BUILT_IN);
    googleAnswers(page, "https://login.example.com/v3/signin/rejected");
    expect(browsers.fact("t1")).not.toHaveProperty("googleRefused");
  });
});
