import * as m from "@shared/i18n/messages.generated";
import { stopViewWords, type TaskBrowserFact } from "@shared/taskBrowser";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CREWMATE_FILES_TASK as TASK_ID } from "../fixtures/crewmateTabFiles";
import { deferred } from "../helpers/deferred";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * From "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay": a button of a
 * task's browser reads as working from the press, since only that browser can
 * say what comes of it (primitives/predicted-changes.md, "Classing a change").
 */

type Said = { ok: true } | { ok: false; text: string };
const OPEN: Extract<TaskBrowserFact, { state: "open" }> = {
  state: "open",
  site: "keys.example",
  url: "https://keys.example/tokens/new",
  title: "New access token",
  control: "captain",
  session: "run-1",
  generation: 1,
};

const press = (name: string) => page.getByRole("button", { name, exact: true });

/** The window on the task's browser, whose computer shows what `there` holds at each read. */
async function browserWindow(there: { shows: TaskBrowserFact }) {
  const home = subscribed(await seededHome());
  const bridge = fakeBridge(home);
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home reads no task detail");
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(id)),
    browser: there.shows,
  }));
  const open = async () => {
    await openSize();
    await openWindow(bridge);
    const { useShellStore } = await import("../../src/renderer/src/app/store");
    useShellStore.getState().openBrowserView(TASK_ID);
    await expect.element(press(m.cardBrowserReload())).toBeVisible();
    await stageAtRest();
  };
  return { bridge, home, open };
}

test("a move through the page's history reads as working until the newest one is answered, and says why it was not made", async () => {
  const { bridge, open } = await browserWindow({ shows: OPEN });
  const answers = [deferred<Said>(), deferred<Said>()] as const;
  const moves = () =>
    bridge.requests("inf:browser:input").filter(([, input]) => input.kind === "go").length;
  bridge.answer("inf:browser:input", (_task, input) =>
    input.kind === "go" ? (answers[moves() - 1] ?? answers[1]).promise : { ok: true },
  );
  await open();
  const working = () => document.querySelector("[data-task-browser] [data-working]")?.textContent;
  expect(working()).toBeUndefined();

  await userEvent.click(press(m.cardBrowserReload()));
  await expect.poll(working).toBe(m.uiButtonPending());
  (press(m.cardBrowserBack()).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(moves).toBe(2);

  // The older one's answer ends nothing while the newer one is out.
  const readings = () => bridge.requests("inf:tasks:detail").length;
  const before = readings();
  answers[0].resolve({ ok: false, text: "The page is still loading." });
  // A refusal is said once the page it was refused on is read.
  await expect.poll(readings).toBeGreaterThan(before);
  await new Promise(requestAnimationFrame);
  expect(working()).toBe(m.uiButtonPending());
  await expect.element(page.getByText("The page is still loading.")).not.toBeInTheDocument();

  answers[1].resolve({ ok: false, text: "Going back would send the form again." });
  await expect.element(page.getByText("Going back would send the form again.")).toBeVisible();
  expect(working()).toBeUndefined();
});

test("a refusal stays through the late news of the page it was refused on, and goes with the next page", async () => {
  const at = (path: string) => ({ ...OPEN, url: `https://keys.example/${path}` });
  const there: { shows: TaskBrowserFact } = { shows: at("next") };
  const { bridge, home, open } = await browserWindow(there);
  const refusal = "Reloading would send the form again.";
  bridge.answer("inf:browser:input", (_task, input) =>
    input.kind === "go" ? { ok: false, text: refusal } : { ok: true },
  );
  await open();
  const board = home["inf:tasks:board"];
  if (!board || typeof board === "function") throw new Error("The seeded home read no board");
  const address = () => document.querySelector("[data-task-browser]")?.textContent;
  await expect.poll(address).toContain("/next");

  // The page moved there, and this window has not heard of it as Reload is refused.
  there.shows = at("kept");
  await userEvent.click(press(m.cardBrowserReload()));
  await expect.element(page.getByText(refusal)).toBeVisible();
  expect(address()).toContain("/next");

  bridge.push("inf:tasks", board);
  await expect.poll(address).toContain("/kept");
  await new Promise(requestAnimationFrame);
  await expect.element(page.getByText(refusal)).toBeVisible();

  there.shows = at("after");
  bridge.push("inf:tasks", board);
  await expect.poll(address).toContain("/after");
  await expect.element(page.getByText(refusal)).not.toBeInTheDocument();
});

test.each(["after", "before"] as const)(
  "a press refused by a browser that had stopped leaves why it stopped, heard %s the refusal, and Open again's own refusal stays",
  async (heard) => {
    const stopped: Extract<TaskBrowserFact, { state: "stopped" }> = {
      state: "stopped",
      site: OPEN.site,
      url: OPEN.url,
      stopped: "idle",
      at: 1,
      session: OPEN.session,
      generation: OPEN.generation,
    };
    const there: { shows: TaskBrowserFact } = { shows: OPEN };
    const { bridge, home, open } = await browserWindow(there);
    const answer = deferred<Said>();
    bridge.answer("inf:browser:input", (_task, input) =>
      input.kind === "go" ? answer.promise : { ok: true },
    );
    const notReopened = "Every browser here is in use.";
    bridge.answer("inf:browser:reopen", { ok: false, text: notReopened });
    await open();
    const board = home["inf:tasks:board"];
    if (!board || typeof board === "function") throw new Error("The seeded home read no board");
    const view = () => document.querySelector("[data-task-browser]");
    const why = page.getByText(stopViewWords(stopped).lead);
    const readings = () => bridge.requests("inf:tasks:detail").length;
    const refuse = async () => {
      const before = readings();
      answer.resolve({ ok: false, text: "You do not have control of this browser." });
      await expect.poll(readings).toBeGreaterThan(before);
      await new Promise(requestAnimationFrame);
    };

    await userEvent.click(press(m.cardBrowserReload()));
    there.shows = stopped;
    if (heard === "after") await refuse();
    bridge.push("inf:tasks", board);
    await expect.poll(() => view()?.querySelector("[data-browser-stopped]")).toBeTruthy();
    if (heard === "before") await refuse();
    await expect.element(why).toBeVisible();

    await userEvent.click(press(m.cardBrowserOpenAgain()));
    await expect.element(page.getByText(notReopened)).toBeVisible();
    const before = readings();
    bridge.push("inf:tasks", board);
    await expect.poll(readings).toBeGreaterThan(before);
    await new Promise(requestAnimationFrame);
    await expect.element(page.getByText(notReopened)).toBeVisible();
  },
);
