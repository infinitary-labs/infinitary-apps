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

// The seeded captain step's title (tests/helpers/browserHomes/project-focus-still-click.ts).
const SENT_REFUSAL = "The crewmate had already finished.";
const STEP_TITLE = "Install the new version on the Mac mini";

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

/** One board in one page; `show` revises its ask in place, as the app revises the open board's card. */
function mount(board: TaskBoard) {
  const style = document.createElement("style");
  style.textContent = `${panelStylesheet()}\n${boardCss}`;
  document.head.append(style);
  const host = document.createElement("div");
  host.style.width = "760px";
  document.body.append(host);
  const root = createRoot(host);
  mounted = { host, style, root };
  const opened: string[] = [];
  /** The detail reads a Stop asks for, held until the test answers them. */
  const details: ((detail: unknown) => void)[] = [];
  /** The moves the board sent, held until the test lets them finish. */
  const runs: (() => void)[] = [];
  let revision = 0;
  const show = (data: unknown, focusedProjectId: string | null) => {
    revision += 1;
    const props = {
      reads: {
        subscribe: (name: string, ...rest: unknown[]) => {
          const listener = rest.find((each) => typeof each === "function") as (v: unknown) => void;
          if (name === "tasks.board") queueMicrotask(() => listener(board));
          if (name === "tasks.detail") details.push(listener);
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
      tasks: {
        run: () => new Promise((done) => runs.push(() => done({ ok: false, text: SENT_REFUSAL }))),
      },
      view: { focusedProjectId, openTaskIds: [], shownTaskId: null },
      keys: {},
      card: { data, revision, kept: null, keep: async () => {} },
    } as unknown as PanelProps;
    flushSync(() => root.render(<TaskBoardCard {...props} />));
  };
  return { host, opened, show, details, runs };
}

/** The ids the list draws once the ask has opened it, and whether the Waiting band is drawn above it. */
async function listed(host: HTMLElement, lane: string, label: string) {
  await expect
    .poll(() => host.querySelector(`[data-board-list="${lane}"] .fm-board-lane-label`)?.textContent)
    .toBe(label);
  const ids = [...host.querySelectorAll(`[data-board-list="${lane}"] [data-board-tile]`)]
    .map((tile) => tile.getAttribute("data-board-tile") ?? "")
    .sort();
  const steps = [...host.querySelectorAll(`[data-board-list="${lane}"] [data-board-tile]`)]
    .map((tile) => {
      const text = tile.textContent ?? "";
      return text.includes(STEP_TITLE)
        ? (/^([A-Z]+)-\d+/.exec(text)?.[1] ?? "")
        : `not a step: ${text}`;
    })
    .sort();
  return {
    ids,
    steps,
    band: host.querySelector('[data-board-lane="waiting"].fm-board-band') !== null,
  };
}

test("each ask the pill sends lists only its own status, across projects and in one", async () => {
  const board = await boardOf();
  const web = board.projects.find((project) => project.name === "website")?.id ?? null;
  expect(web).not.toBeNull();
  const view = mount(board);

  // Section: all projects. Working and Idle draw no Waiting band above them.
  view.show({ focus: "working", light: "now" }, null);
  expect(await listed(view.host, "working", "working")).toMatchObject({
    ids: ["inf-run", "web-run"],
    band: false,
  });
  // Find and the tag chips step aside: neither narrows a count list.
  expect(view.host.querySelector("[data-board-find]")).toBeNull();
  view.show({ focus: "working", light: "idle" }, null);
  expect(await listed(view.host, "working", "idle")).toMatchObject({
    ids: ["inf-idle", "web-idle"],
    band: false,
  });
  view.show({ focus: "waiting" }, null);
  const waiting = await listed(view.host, "waiting", "waiting on you");
  // The seeded home sets one captain step aside in each project: INF's and WEB's.
  expect(waiting.steps).toEqual(["INF", "WEB"]);

  // Section: one project's focus narrows each list to its own tasks.
  view.show({ focus: "waiting" }, web);
  expect((await listed(view.host, "waiting", "waiting on you")).steps).toEqual(["WEB"]);
  view.show({ focus: "working", light: "now" }, web);
  expect((await listed(view.host, "working", "working")).ids).toEqual(["web-run"]);
  view.show({ focus: "working", light: "idle" }, web);
  expect((await listed(view.host, "working", "idle")).ids).toEqual(["web-idle"]);
  expect(view.host.querySelector("[data-board-empty]")).toBeNull();

  // Section: a press on a row asks the app to open that task.
  view.host.querySelector<HTMLElement>('[data-board-tile="web-idle"]')?.click();
  await expect.poll(() => view.opened).toEqual(["web-idle"]);
});

test("a Stop asked on the ordinary board and one asked in a count list keep their own confirmation, in either reply order", async () => {
  const board = await boardOf();
  const stoppable = {
    ...board,
    tasks: board.tasks.map((task) =>
      task.workPosture ? { ...task, moves: { ...task.moves, "stop-task": { ok: true } } } : task,
    ),
  } as TaskBoard;
  const askStop = async (view: ReturnType<typeof mount>, id: string) => {
    view.host.querySelector<HTMLElement>(`[data-board-more="${id}"] button`)?.click();
    const item = await vi.waitUntil(() =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) =>
        /asks once/i.test(each.textContent ?? ""),
      ),
    );
    item.click();
  };
  const confirms = (view: ReturnType<typeof mount>) =>
    view.host.querySelectorAll("[data-board-confirm]").length;

  for (const order of ["older first", "newer first"] as const) {
    const view = mount(stoppable);
    view.show(null, null);
    await expect.poll(() => view.host.querySelector('[data-board-tile="inf-run"]')).not.toBeNull();
    await askStop(view, "inf-run");
    await expect.poll(() => view.details.length).toBe(1);
    view.show({ focus: "working", light: "now" }, null);
    await listed(view.host, "working", "working");
    await askStop(view, "inf-run");
    await expect.poll(() => view.details.length).toBe(2);
    const [older, newer] = view.details;
    for (const answer of order === "older first" ? [older, newer] : [newer, older])
      answer?.({ openQuestions: [] });
    // The confirmation the count list asked for is the one standing.
    await expect.poll(() => confirms(view)).toBe(1);
    expect(
      view.host.querySelector('[data-board-list="working"] [data-board-confirm]'),
    ).not.toBeNull();
    mounted?.root.unmount();
    mounted?.host.remove();
    mounted?.style.remove();
    mounted = null;
  }
});

test("a Stop already sent from the ordinary board finishes without taking focus from a newer confirmation", async () => {
  const board = await boardOf();
  const view = mount({
    ...board,
    tasks: board.tasks.map((task) =>
      task.workPosture ? { ...task, moves: { ...task.moves, "stop-task": { ok: true } } } : task,
    ),
  } as TaskBoard);
  const askStop = async () => {
    view.host.querySelector<HTMLElement>('[data-board-more="inf-run"] button')?.click();
    const item = await vi.waitUntil(() =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) =>
        /asks once/i.test(each.textContent ?? ""),
      ),
    );
    item.click();
  };
  view.show(null, null);
  await expect.poll(() => view.host.querySelector('[data-board-tile="inf-run"]')).not.toBeNull();
  await askStop();
  await expect.poll(() => view.details.length).toBe(1);
  view.details[0]?.({ openQuestions: [] });
  await expect
    .poll(() => view.host.querySelector("[data-board-confirm-act=go] button"))
    .not.toBeNull();
  view.host.querySelector<HTMLElement>("[data-board-confirm-act=go] button")?.click();
  await expect.poll(() => view.runs.length).toBe(1);

  view.show({ focus: "working", light: "now" }, null);
  await listed(view.host, "working", "working");
  await askStop();
  await expect.poll(() => view.details.length).toBe(2);
  view.details[1]?.({ openQuestions: [] });
  const cancel = await vi.waitUntil(() =>
    view.host.querySelector<HTMLElement>("[data-board-confirm-act=cancel] button"),
  );
  cancel.focus();
  view.runs[0]?.();
  // The sent move's refusal is still said once it finishes.
  await expect
    .poll(() => view.host.querySelector("[data-board-live=refused]")?.textContent)
    .toContain(SENT_REFUSAL);
  expect(document.activeElement).toBe(cancel);
});
