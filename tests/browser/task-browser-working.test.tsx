import * as m from "@shared/i18n/messages.generated";
import type { TaskBrowserFact } from "@shared/taskBrowser";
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

test("a move through the page's history reads as working until the newest one is answered, and says why it was not made", async () => {
  const home = subscribed(await seededHome());
  const bridge = fakeBridge(home);
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home reads no task detail");
  bridge.answer("inf:tasks:detail", async (id) => ({ ...(await detailOf(id)), browser: OPEN }));
  const answers = [deferred<Said>(), deferred<Said>()] as const;
  const moves = () =>
    bridge.requests("inf:browser:input").filter(([, input]) => input.kind === "go").length;
  bridge.answer("inf:browser:input", (_task, input) =>
    input.kind === "go" ? (answers[moves() - 1] ?? answers[1]).promise : { ok: true },
  );
  await openSize();
  await openWindow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openBrowserView(TASK_ID);
  const press = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.element(press(m.cardBrowserReload())).toBeVisible();
  await stageAtRest();
  const working = () => document.querySelector("[data-task-browser] [data-working]")?.textContent;
  expect(working()).toBeUndefined();

  await userEvent.click(press(m.cardBrowserReload()));
  await expect.poll(working).toBe(m.uiButtonPending());
  (press(m.cardBrowserBack()).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(moves).toBe(2);

  // The older one's answer ends nothing while the newer one is out.
  answers[0].resolve({ ok: false, text: "The page is still loading." });
  await new Promise(requestAnimationFrame);
  expect(working()).toBe(m.uiButtonPending());
  await expect.element(page.getByText("The page is still loading.")).not.toBeInTheDocument();

  answers[1].resolve({ ok: false, text: "Going back would send the form again." });
  await expect.element(page.getByText("Going back would send the form again.")).toBeVisible();
  expect(working()).toBeUndefined();
});
