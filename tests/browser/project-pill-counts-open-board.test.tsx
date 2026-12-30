import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { projectFocus } from "../../src/renderer/src/app/projectFocus";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

// The captain's ask (SCR-454): pressing the waiting on you, working or idle
// count on the top bar's project pill asks the task board for the list of
// that status, as a press anywhere else on the pill still opens the project row.

const PROJECTS = [
  { repoId: "repo-inf", name: "infinitary", key: "INF" },
  { repoId: "repo-web", name: "website", key: "WEB" },
];

const WORK = [
  { id: "inf-run", title: "Fix the Linux window buttons", repoId: "repo-inf", state: "running" },
  { id: "inf-idle", title: "Tidy the release notes", repoId: "repo-inf" },
  { id: "inf-wait", title: "Install the new version", repoId: "repo-inf" },
  { id: "web-run", title: "Refresh the pricing page", repoId: "repo-web", state: "running" },
  { id: "web-idle", title: "Resize the hero picture", repoId: "repo-web" },
  { id: "web-wait", title: "Approve the new footer", repoId: "repo-web" },
];

function part(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`The window drew no ${selector}`);
  return page.elementLocator(element);
}

async function openWith() {
  const seeded = subscribed(
    await seededHome({ projects: PROJECTS, work: WORK, waitsOn: ["inf-wait", "web-wait"] }),
  );
  const read = seeded["inf:tasks:board"];
  if (!read || typeof read === "function") throw new Error("The seeded home read no board");
  // The core holds no live turn for a seeded crewmate, so it reads every one as idle; the two
  // tasks that stand for crew working now are given the turn the host would report.
  const running = new Set(WORK.filter((task) => task.state === "running").map((task) => task.id));
  const board = {
    ...read,
    tasks: read.tasks.map((task) =>
      running.has(task.id)
        ? { ...task, workPosture: { state: "active", reason: "turn" } as const }
        : task,
    ),
  };
  const bridge = fakeBridge({ ...seeded, "inf:tasks:board": board });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  bridge.push("inf:tasks", board);
  await expect.poll(() => document.querySelector('[data-pf-count="waiting"]')).not.toBeNull();
  return { bridge, web: board.projects.find((project) => project.name === "website")?.id ?? "" };
}

const COUNT = (kind: string) => `[data-project-focus-pill] ~ [data-pf-count="${kind}"]`;

/** Reaches a count the way a keyboard does (Tab onto it, then Enter) or a pointer does, and reads what the board is asked. */
async function press(kind: "waiting" | "working" | "idle", how: "pointer" | "keyboard") {
  if (how === "pointer") await userEvent.click(part(COUNT(kind)));
  else {
    // Tab from the name reaches the counts in order; the arrow is no stop of its own.
    document.querySelector<HTMLElement>("[data-project-focus-pill]")?.focus();
    for (let step = 0; step < ["waiting", "working", "idle"].indexOf(kind) + 1; step += 1)
      await userEvent.tab();
    expect(document.activeElement?.getAttribute("data-pf-count")).toBe(kind);
    await userEvent.keyboard("{Enter}");
  }
  await expect.poll(() => asked()).not.toBeNull();
  expect(document.querySelector("[data-project-focus-row]")).toBeNull();
  const data = asked();
  useShellStore.getState().closePanelCard("now", "board");
  await expect.poll(() => asked()).toBeNull();
  return data;
}

function asked(): unknown {
  const held = useShellStore.getState().records.find((r) => "panelCard" in r);
  return held && "panelCard" in held ? held.panelCard.data : null;
}

test("the name and arrow open the row, and each count asks the board for its own list", async () => {
  const { web } = await openWith();
  // Section: a press on the name opens the row and asks for no board.
  await userEvent.click(part("[data-project-focus-pill]"));
  await expect.poll(() => document.querySelector("[data-project-focus-row]")).not.toBeNull();
  expect(asked()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-project-focus-row]")).toBeNull();

  // Section: the arrow opens the row too.
  await userEvent.click(part(".fm-pf-go"));
  await expect.poll(() => document.querySelector("[data-project-focus-row]")).not.toBeNull();
  expect(asked()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-project-focus-row]")).toBeNull();

  // Section: every count is a named button of its own, and each asks for its own list, by key and pointer.
  for (const kind of ["waiting", "working", "idle"] as const) {
    const button = document.querySelector<HTMLButtonElement>(COUNT(kind));
    expect(button?.tagName).toBe("BUTTON");
    expect(button?.getAttribute("aria-label")).toMatch(/^Show the \d+ /);
  }
  expect(await press("waiting", "keyboard")).toEqual({ focus: "waiting" });
  expect(await press("working", "keyboard")).toEqual({ focus: "working", light: "now" });
  expect(await press("idle", "keyboard")).toEqual({ focus: "working", light: "idle" });

  // Section: with one project focused every count still asks, and the board narrows to that focus.
  projectFocus.pick(web);
  await expect.poll(() => projectFocus.state().focus).toBe(web);
  expect(await press("waiting", "pointer")).toEqual({ focus: "waiting" });
  expect(await press("working", "pointer")).toEqual({ focus: "working", light: "now" });
  expect(await press("idle", "pointer")).toEqual({ focus: "working", light: "idle" });
});
