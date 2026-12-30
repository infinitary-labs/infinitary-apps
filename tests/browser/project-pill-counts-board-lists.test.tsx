import type { PanelProps } from "@infinitary/contracts";
import type { TaskBoard } from "@shared/tasks";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import boardCss from "../../src/panels/now/board.css?raw";
import TaskBoardCard from "../../src/panels/now/cards/board";
import { panelStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";
import { presentBoard } from "../../src/shared/taskWaiting";
import { seededHome } from "./freshHome";

// The panel's build reads its stylesheet as text; this page lays it out from the same file.
vi.mock("../../src/panels/now/board.css", () => ({ default: "" }));

/**
 * The captain's ask (SCR-454): each count on the project pill opens its own
 * list with access to its cards. The pill asks the task board's card for a
 * list (`{ focus, light }`); this draws the real board card with such an ask
 * on a seeded core home with mixed statuses in two projects, and reads the
 * rows it lists and the task a press on a row opens.
 *
 * Layer: the Tasks panel's board card in one page, as board-wait-dot.test.tsx.
 */

const PROJECTS = [
  { repoId: "repo-inf", name: "infinitary", key: "INF" },
  { repoId: "repo-web", name: "website", key: "WEB" },
];
const WORK = [
  { id: "inf-run", title: "Fix the Linux window buttons", repoId: "repo-inf", state: "running" },
  { id: "inf-idle", title: "Tidy the release notes", repoId: "repo-inf" },
  { id: "web-run", title: "Refresh the pricing page", repoId: "repo-web", state: "running" },
  { id: "web-idle", title: "Resize the hero picture", repoId: "repo-web" },
];
const SEEDED = new Set(WORK.map((task) => task.id));

let mounted: { host: HTMLElement; style: HTMLStyleElement; root: Root } | null = null;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted?.style.remove();
  mounted = null;
});

async function boardOf(): Promise<TaskBoard> {
  const home = await seededHome({
    projects: PROJECTS,
    work: WORK,
    waitsOn: ["inf-idle", "web-idle"],
  });
  const read = presentBoard(home["inf:tasks:board"] as TaskBoard, []);
  // The core holds no live turn for a seeded crewmate; the two running ones get the host's turn posture.
  const running = new Set(WORK.filter((task) => task.state === "running").map((task) => task.id));
  return {
    ...read,
    tasks: read.tasks.map((task) =>
      running.has(task.id)
        ? { ...task, workPosture: { state: "active", reason: "turn" } as const }
        : task,
    ),
  };
}

function mount(board: TaskBoard, data: unknown, focusedProjectId: string | null) {
  const style = document.createElement("style");
  style.textContent = `${panelStylesheet()}\n${boardCss}`;
  document.head.append(style);
  const host = document.createElement("div");
  host.style.width = "760px";
  document.body.append(host);
  const root = createRoot(host);
  mounted = { host, style, root };
  const opened: string[] = [];
  const props = {
    reads: {
      subscribe: (name: string, ...rest: unknown[]) => {
        const listener = rest.find((each) => typeof each === "function") as (v: unknown) => void;
        if (name === "tasks.board") queueMicrotask(() => listener(board));
        return () => {};
      },
    },
    point: {
      aim: async () => {},
      peekTask: () => {},
      openTask: async (id: string) => {
        opened.push(id);
        return true;
      },
      showCard: async () => true,
      focusProject: async () => true,
    },
    tasks: { run: async () => ({ ok: true }) },
    view: { focusedProjectId, openTaskIds: [], shownTaskId: null },
    keys: {},
    card: { data, revision: 1, kept: null, keep: async () => {} },
  } as unknown as PanelProps;
  flushSync(() => root.render(<TaskBoardCard {...props} />));
  return { host, opened };
}

/** The ids the one list draws, once the ask has opened it. */
async function listed(host: HTMLElement, lane: string): Promise<string[]> {
  await expect.poll(() => host.querySelector(`[data-board-list="${lane}"]`)).not.toBeNull();
  return [...host.querySelectorAll(`[data-board-list="${lane}"] [data-board-tile]`)]
    .map((tile) => tile.getAttribute("data-board-tile") ?? "")
    .sort();
}

test("each ask the pill sends lists only its own status, across projects and in one", async () => {
  const board = await boardOf();
  const web = board.projects.find((project) => project.name === "website")?.id ?? null;
  expect(web).not.toBeNull();

  // Section: all projects, working now.
  let view = mount(board, { focus: "working", light: "now" }, null);
  expect(await listed(view.host, "working")).toEqual(["inf-run", "web-run"]);
  mounted?.root.unmount();
  view.host.remove();

  // Section: all projects, idle: the finished crewmates, no running one, no waiting step.
  view = mount(board, { focus: "working", light: "idle" }, null);
  expect(await listed(view.host, "working")).toEqual(["inf-idle", "web-idle"]);
  expect(
    view.host.querySelector("[data-board-lane-head='working'] .fm-board-lane-label")?.textContent,
  ).toBe("idle");
  mounted?.root.unmount();
  view.host.remove();

  // Section: waiting on you lists the steps only the captain can take, none of the seeded crewmates.
  view = mount(board, { focus: "waiting" }, null);
  const waiting = await listed(view.host, "waiting");
  expect(waiting).toHaveLength(2);
  expect(waiting.filter((id) => SEEDED.has(id))).toEqual([]);
  mounted?.root.unmount();
  view.host.remove();

  // Section: one project's focus narrows a list to its own tasks, and a press opens the task.
  view = mount(board, { focus: "working", light: "idle" }, web);
  expect(await listed(view.host, "working")).toEqual(["web-idle"]);
  const tile = view.host.querySelector<HTMLElement>('[data-board-tile="web-idle"]');
  tile?.click();
  await expect.poll(() => view.opened).toEqual(["web-idle"]);
});
