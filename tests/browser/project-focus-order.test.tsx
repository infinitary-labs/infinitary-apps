import type { TaskBoard } from "@shared/tasks";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { projectFocus } from "../../src/renderer/src/app/projectFocus";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

// Issue #889 asks for the busy projects first, and its maintainer that a pill
// does not move while someone is about to press it.

/** More projects than the row has room for at the app's own size, so it ends in +N. */
const PROJECTS = [
  { repoId: "repo-har", name: "harbour-map", key: "HAR" },
  { repoId: "repo-tid", name: "tide-tables", key: "TID" },
  { repoId: "repo-lig", name: "lighthouse", key: "LIG" },
  { repoId: "repo-fer", name: "ferry-bookings", key: "FER" },
  { repoId: "repo-sai", name: "sail-loft", key: "SAI" },
  { repoId: "repo-cha", name: "chart-room", key: "CHA" },
  { repoId: "repo-qua", name: "quay-cafe", key: "QUA" },
  { repoId: "repo-doc", name: "dock-roster", key: "DOC" },
  { repoId: "repo-web", name: "website", key: "WEB" },
];

const WORK = [
  { id: "tid-1", title: "Print the spring tables", repoId: "repo-tid" },
  { id: "doc-1", title: "Fill the night roster", repoId: "repo-doc" },
  { id: "web-1", title: "Refresh the pricing page", repoId: "repo-web" },
];

const WAITS_ON = ["tid-1", "doc-1", "web-1"];

function part(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`The window drew no ${selector}`);
  return page.elementLocator(element);
}

/** Every pill drawn: its project, its words and its box, in order. */
function drawn(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[data-project-focus-option]")].map((pill) => {
    const { x, y, width, height } = pill.getBoundingClientRect();
    return [pill.dataset.projectFocusOption, pill.ariaLabel, x, y, width, height].join(" ");
  });
}

const order = () => drawn().map((pill) => pill.split(" ")[0]);

async function openRow(): Promise<void> {
  await userEvent.click(part("[data-project-focus-pill]"));
  await expect.poll(() => document.querySelector('[data-project-focus="open"]')).not.toBeNull();
  await userEvent.click(part("[data-project-focus-more]"));
  await expect.poll(() => document.querySelector("[data-project-focus-menu]")).not.toBeNull();
  const root = document.querySelector("[data-project-focus]");
  await Promise.all((root?.getAnimations({ subtree: true }) ?? []).map((a) => a.finished));
}

test("an open row keeps every pill still while the board changes, and the next opening shows the new order", async () => {
  const home = subscribed(await seededHome({ projects: PROJECTS, work: WORK, waitsOn: WAITS_ON }));
  const bridge = fakeBridge(home);
  // The core keeps the layout the window sends.
  bridge.answer("inf:settings:layout:set", (layout) => layout);
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  const seeded = home["inf:tasks:board"];
  if (!seeded || typeof seeded === "function") throw new Error("The seeded home read no board");
  /** The board while only these projects' steps still wait on the captain. */
  const waitingIn = (seq: number, ...keys: string[]): TaskBoard => ({
    ...seeded,
    seq: seeded.seq + seq,
    tasks: seeded.tasks.filter(
      (task) =>
        WORK.some((work) => work.id === task.id) ||
        seeded.projects.some(({ id, key }) => id === task.projectId && keys.includes(key)),
    ),
  });
  /** What the window last heard, since an open row must not show it. */
  const heard = () => projectFocus.state().pills?.waiting;

  bridge.push("inf:tasks", waitingIn(1, "WEB"));
  await expect.poll(heard).toBe(1);
  await openRow();
  expect(order().slice(0, 4)).toEqual(["all", "WEB", "HAR", "TID"]);
  const before = drawn();

  // Website's step is done and two projects start to wait, one in the row and one behind +N.
  bridge.push("inf:tasks", waitingIn(2, "TID", "DOC"));
  await expect.poll(heard).toBe(2);
  expect(drawn()).toEqual(before);

  // The press lands on the pill that was under the pointer all along.
  await userEvent.click(part('[data-project-focus-option="HAR"]'));
  await expect
    .poll(() => document.querySelector("[data-project-focus-pill]")?.textContent)
    .toContain("harbour-map");

  await openRow();
  expect(order().slice(0, 5)).toEqual(["all", "TID", "DOC", "HAR", "LIG"]);

  // A change that lands while the row folds waits for the next opening too.
  const inRow = () =>
    [...document.querySelectorAll("[data-project-focus-row] [data-project-focus-option]")]
      .map((pill) => pill.ariaLabel)
      .join("\n");
  const opened = inRow();
  const folding = new Set<string>();
  projectFocus.setOpen(false);
  bridge.push("inf:tasks", waitingIn(3, "WEB"));
  while (document.querySelector("[data-project-focus-row]")) {
    if (heard() === 1) folding.add(inRow());
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  expect([...folding]).toEqual([opened]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
