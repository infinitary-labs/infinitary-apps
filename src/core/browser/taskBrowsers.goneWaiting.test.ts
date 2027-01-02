import { describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostLoadOutcome } from "../host";

/**
 * Outside issue #2837: a task browser whose window was closed read as a
 * crash, and the crewmate whose hand-off card waited for it heard nothing
 * until the captain pressed the card's button.
 */

const PAGE = { url: "http://localhost:5173/" };
const ASK = {
  site: "localhost:5173",
  reason: "The account page needs your sign-in",
  after: "read the account page",
};

async function openedWithCardWaiting() {
  const h = harness({ session: "run-1" });
  const browser = h.browsers.forTask("t1");
  await browser.navigate(PAGE);
  const asked = await h.browsers.requestHelp("t1", ASK);
  if (!asked.ok) throw new Error(asked.text);
  return { ...h, browser, handle: asked.handle };
}

describe("a task browser that ends while its hand-off card waits", () => {
  it("words a closed window as closed, not as a crash, for the timeline and the crewmate", async () => {
    const { browser, pages, notes } = await openedWithCardWaiting();
    pages[0]?.opened.onGone("closed");
    expect(notes).toContain("t1: its browser's window was closed");
    const next = (await browser.inspect({})).text;
    expect(next).toBe(
      "This task's browser had its window closed. Run `infinitary-browser-axi open <url>` to open a fresh one.",
    );
  });

  it("keeps a crash worded as stopped working", async () => {
    const { browser, pages, notes } = await openedWithCardWaiting();
    pages[0]?.opened.onGone("crashed");
    expect(notes).toContain("t1: its browser stopped working and was closed");
    expect((await browser.inspect({})).text).toContain("stopped working (crashed)");
  });

  for (const [reason, closed] of [
    ["closed", true],
    ["crashed", false],
    ["Google Chrome closed", false],
  ] as const) {
    it(`wakes the crewmate whose card waits once, for ${reason}`, async () => {
      const { pages, waitingGone } = await openedWithCardWaiting();
      pages[0]?.opened.onGone(reason);
      expect(waitingGone).toEqual([
        {
          taskId: "t1",
          gone: { once: "browser-gone:run-1:t1:1", closed, session: "run-1", generation: 1 },
        },
      ]);
    });
  }

  it("wakes nobody when no card waits for the browser", async () => {
    const h = harness({ session: "run-1" });
    await h.browsers.forTask("t1").navigate(PAGE);
    h.pages[0]?.opened.onGone("closed");
    expect(h.waitingGone).toEqual([]);
  });

  it("wakes the crewmate while the captain's take has not yet passed the page", async () => {
    const h = harness({ session: "run-1" });
    const browser = h.browsers.forTask("t1");
    await browser.navigate(PAGE);
    // A command still loading when the request goes up is what keeps the captain's take pending.
    const load = deferred<HostLoadOutcome>();
    (h.pages[0] as FakePage).pendingLoad = load.promise;
    const running = browser.navigate({ url: "http://localhost:5173/slow" });
    await new Promise((resolve) => setImmediate(resolve));
    const asking = h.browsers.requestHelp("t1", ASK);
    expect(h.browsers.fact("t1")).toMatchObject({ control: "waiting" });
    const taking = h.browsers.takeControl("t1", { session: "run-1", generation: 1 });
    expect(h.browsers.fact("t1")).toMatchObject({ control: "taking" });
    h.pages[0]?.opened.onGone("closed");
    expect(h.waitingGone).toHaveLength(1);
    load.resolve({ ok: true });
    const [, , taken] = await Promise.all([running, asking, taking]);
    // The captain never gets the page: the take refuses once the browser has gone.
    expect(taken.ok).toBe(false);
  });

  it("wakes nobody when the captain holds the browser", async () => {
    const { browsers, pages, waitingGone, handle } = await openedWithCardWaiting();
    await browsers.takeControl("t1", handle);
    pages[0]?.opened.onGone("closed");
    expect(waitingGone).toEqual([]);
  });
});
