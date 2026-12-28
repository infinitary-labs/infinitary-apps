import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

// The captain's ask (SCR-454): pressing the waiting on you, working or idle
// count on the top bar's project pill shows the tasks it counts, as a
// press anywhere else on the pill still opens the project row.

const PROJECTS = [
  { repoId: "repo-inf", name: "infinitary", key: "INF" },
  { repoId: "repo-web", name: "website", key: "WEB" },
];

const WORK = [
  { id: "inf-1", title: "Fix the Linux window buttons", repoId: "repo-inf" },
  { id: "web-1", title: "Refresh the pricing page", repoId: "repo-web" },
];

function part(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`The window drew no ${selector}`);
  return page.elementLocator(element);
}

async function openWith() {
  const home = subscribed(await seededHome({ projects: PROJECTS, work: WORK, waitsOn: ["inf-1"] }));
  const bridge = fakeBridge(home);
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  const board = home["inf:tasks:board"];
  if (!board || typeof board === "function") throw new Error("The seeded home read no board");
  bridge.push("inf:tasks", board);
  await expect.poll(() => document.querySelector('[data-pf-count="waiting"]')).not.toBeNull();
  return bridge;
}

test("the pill's name opens the project row and a count puts up the task board", async () => {
  const bridge = await openWith();
  // Section: a press on the name opens the row and no board.
  await userEvent.click(part("[data-project-focus-pill]"), { position: { x: 12, y: 13 } });
  await expect.poll(() => document.querySelector("[data-project-focus-row]")).not.toBeNull();
  expect(document.querySelector("[data-panel-card]")).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-project-focus-row]")).toBeNull();

  // Section: a press on a count puts up the board and leaves the row folded.
  await userEvent.click(part('[data-project-focus-pill] [data-pf-count="waiting"]'));
  await expect.poll(() => document.querySelector("[data-panel-card]")).not.toBeNull();
  expect(document.querySelector("[data-project-focus-row]")).toBeNull();
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
