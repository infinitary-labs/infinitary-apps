import type { TaskBoard } from "@shared/tasks";
import { expect } from "vitest";
import { page, userEvent } from "vitest/browser";
import { projectFocus } from "../../src/renderer/src/app/projectFocus";
import { railStore } from "../../src/renderer/src/plugins/railStore";
import { type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openWindow } from "./window";

/** The window and readings the project order tests share, one for the desktop's row and one for the phone's Filter. */

/** More projects than the row has room for at the app's own size, so it ends in +N. */
export const PROJECTS = [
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

/** Every project but one, to archive. */
export const allBut = (kept: string) =>
  PROJECTS.map(({ key }) => key).filter((key) => key !== kept);

export function part(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`The window drew no ${selector}`);
  return page.elementLocator(element);
}

/** Every choice drawn, +N, the fold and the menu's among them: its project, its words and its box, in order. */
export function drawn(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      "[data-project-focus-option], [data-project-focus-more], [data-project-focus-fold], [data-phone-project]",
    ),
  ].map((choice) => {
    const { x, y, width, height } = choice.getBoundingClientRect();
    const project = choice.dataset.projectFocusOption ?? choice.dataset.phoneProject ?? "";
    return [project, choice.ariaLabel, choice.textContent, x, y, width, height].join("|");
  });
}

export const order = () =>
  drawn()
    .map((choice) => choice.split("|")[0])
    .filter(Boolean);

export const centre = (selector: string) => {
  const { x, y, width, height } = part(selector).element().getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
};

/**
 * A real press at a point of the window, whatever is drawn there by now. The
 * browser provider scales the point it is given in place, so it gets a copy.
 */
export const pressAt = (position: { x: number; y: number }) =>
  userEvent.click(page.elementLocator(document.documentElement), {
    position: { ...position },
    force: true,
  });

/**
 * Presses `selector` the moment the window hears that a project left, before
 * React draws the choice off, and answers whether it was still drawn on.
 */
export function pressAsAProjectLeaves(selector: string): Promise<boolean> {
  const choice = part(selector).element() as HTMLElement;
  const before = offered() ?? 0;
  return new Promise((resolve) => {
    const stop = projectFocus.subscribe(() => {
      if ((offered() ?? 0) >= before) return;
      stop();
      const on = choice.ariaDisabled !== "true";
      choice.click();
      resolve(on);
    });
  });
}

/** The window on the seeded projects, and the pushes that change its board. */
export async function openBoard(prepare?: (bridge: FakeBridge) => void) {
  const home = subscribed(await seededHome({ projects: PROJECTS, work: WORK, waitsOn: WAITS_ON }));
  const bridge = fakeBridge(home);
  // The core keeps the layout the window sends.
  bridge.answer("inf:settings:layout:set", (layout) => layout);
  prepare?.(bridge);
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  const seeded = home["inf:tasks:board"];
  if (!seeded || typeof seeded === "function") throw new Error("The seeded home read no board");
  let seq = seeded.seq;
  /** Pushes the board while only the steps of `waiting` still wait on the captain, with `archived` archived. */
  const push = (waiting: string[], archived: string[] = []) => {
    seq += 1;
    const board: TaskBoard = {
      ...seeded,
      seq,
      projects: seeded.projects.map((project) => ({
        ...project,
        archived: project.archived || archived.includes(project.key),
      })),
      tasks: seeded.tasks.filter(
        (task) =>
          WORK.some((work) => work.id === task.id) ||
          seeded.projects.some(({ id, key }) => id === task.projectId && waiting.includes(key)),
      ),
    };
    bridge.push("inf:tasks", board);
  };
  return { bridge, push };
}

/** Once the desktop's row reads as open. */
export async function rowOpen(): Promise<void> {
  await expect.poll(() => document.querySelector('[data-project-focus="open"]')).not.toBeNull();
}

/** Once the row's own motion has ended. */
async function atRest(): Promise<void> {
  const root = document.querySelector("[data-project-focus]");
  await Promise.all((root?.getAnimations({ subtree: true }) ?? []).map((a) => a.finished));
}

/** The desktop's row, open with its +N menu. */
export async function openRow(): Promise<void> {
  await userEvent.click(part("[data-project-focus-pill]"));
  await rowOpen();
  await userEvent.click(part("[data-project-focus-more]"));
  await expect.poll(() => document.querySelector("[data-project-focus-menu]")).not.toBeNull();
  await atRest();
}

/** What the window last heard, since an open list must not show it. */
export const heard = () => projectFocus.state().pills;
export const waiting = () => heard()?.waiting;
export const offered = () => heard()?.projects.length;
export const focused = () => projectFocus.state().focus;
/** The choice as saved, which with one project left is not yet the focus that holds. */
export const saved = () => railStore.focusedProject();
