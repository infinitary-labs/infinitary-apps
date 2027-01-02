import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { TERMINAL_HOME_ID } from "@shared/terminalStep";
import { joinHome } from "../../src/core/helper/join";
import { renderWake } from "../../src/core/orchestrator/wakes";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask, type TaskSeed } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { crewComposer, crewmateView } from "./crewmateTab";
import { BUILDER } from "./deviceFixtures";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { startHelper } from "./helperRun";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { providerMessages } from "./providerRequest";
import {
  expandDock,
  feedLine,
  openRecord,
  recordCard,
  recordFrame,
  reportLine,
  taskKey,
} from "./rails";
import { shownEntry } from "./stack";
import { filesHolding, showTabByKeys } from "./taskBrowser";
import {
  focusOn,
  pressKey,
  pressWindowKey,
  runFromSearch,
  typeInto,
  untilFocused,
} from "./windowKeys";

/**
 * A terminal in a task's working copy (docs/terminals.md, "In a task's working
 * copy"), end to end by keys alone: where it opens, what leads to it and back,
 * what the task and its crewmate hear of it, and how it ends with the task.
 */

const BOX_NAME = "Build box";
const shown = (page: Page) => page.locator("[data-terminal-shown]");
const screen = (page: Page) => shown(page).locator("[data-terminal-rows]");
const keyboard = (page: Page) => shown(page).getByRole("textbox");
const places = (page: Page) => page.locator("[data-terminal-places]");
const placeKeys = (page: Page) => page.locator("[data-terminal-places-keys]");
const taskRows = (page: Page) => places(page).locator("[data-terminal-place-task]");
const taskRow = (page: Page, id: string) =>
  places(page).locator(`[data-terminal-place-task="${id}"]`);
const refusal = (page: Page) => places(page).locator("[data-terminal-refusal]");
const copyRow = (page: Page) => recordCard(page).locator('[data-task-fact="working-copy"]');
const copyButton = (page: Page) => copyRow(page).locator("[data-record-terminal]");
const open = (at: LaunchedApp) => pressWindowKey(at.app, "`", ["control"]);
const fresh = (at: LaunchedApp) => pressWindowKey(at.app, "~", ["control", "shift"]);

const listed = (page: Page) =>
  page.evaluate(async () => (await window.infinitary.terminal.list()).terminals);

async function typing(page: Page) {
  await expect(shown(page)).toHaveAttribute("data-terminal-state", "open");
  await untilFocused(keyboard(page));
}

async function run(page: Page, line: string) {
  await typeInto(keyboard(page), line);
  await page.keyboard.press("Enter");
}

/** Lights a task's row with the arrows, and opens it. */
async function openRow(page: Page, id: string) {
  await expect(taskRow(page, id)).toBeVisible();
  await untilFocused(placeKeys(page));
  for (let row = 0; row < 12; row++) {
    if ((await taskRow(page, id).getAttribute("aria-selected")) === "true") break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(taskRow(page, id)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await typing(page);
}

/** Seeds while no app runs, as the app's own writer would have left the tasks. */
function seeded<T>(userDataDir: string, seed: (tasks: TaskService) => T): T {
  const db = openDatabase(userDataDir);
  try {
    return seed(new TaskService({ db, strict: true }));
  } finally {
    db.close();
  }
}

test("with a task shown, the key opens its working copy, and its close ends the terminals there", async () => {
  test.setTimeout(150_000);
  const userDataDir = realpathSync(scratchDir("infinitary-task-terminal-"));
  const copyOf = (id: string) => {
    const folder = join(userDataDir, "worktrees", id);
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  const { chart, tide } = seeded(userDataDir, (tasks) => {
    const add = (id: string, title: string, status: TaskSeed["status"]) =>
      seedTask(tasks, {
        id,
        title,
        status,
        branch: id,
        ...(status === "queued" ? { startPolicy: "on-request" as const } : {}),
        worktreeDir: copyOf(id),
      });
    add("later", "Paint the buoys", "queued");
    add("dropped", "Sink the barge", "cancelled");
    return {
      chart: add("chart", "Chart the harbour", "idle"),
      tide: add("tide", "Print the tide table", "idle"),
    };
  });
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = launched;
  try {
    await test.step("another terminal is already open, in the home folder", async () => {
      await open(launched);
      await untilFocused(placeKeys(page));
      await page.keyboard.press("Enter");
      await typing(page);
      await open(launched);
      await expect(page.locator("[data-terminals]")).toHaveCount(0);
    });

    await test.step("the key opens a shell in the shown task's copy, with no list of places", async () => {
      await openRecord(page, chart.key, chart.id);
      // e2e-fixture: reader -- notes whether the list of places is ever drawn from here on
      await page.evaluate(() => {
        const at = window as unknown as { placesDrawn: boolean };
        at.placesDrawn = false;
        new MutationObserver(() => {
          at.placesDrawn ||= document.querySelector("[data-terminal-places]") !== null;
        }).observe(document.body, { childList: true, subtree: true });
      });
      await open(launched);
      await typing(page);
      await run(page, 'echo "in $PWD" ready-$((1))');
      await expect(screen(page)).toContainText("ready-1");
      // The screen wraps a long folder over its rows.
      const words = (await screen(page).innerText()).replaceAll(/\s/g, "");
      expect(words).toContain(`in${chart.worktreeDir}ready-1`.replaceAll(/\s/g, ""));
      expect(
        await page.evaluate(() => (window as unknown as { placesDrawn: boolean }).placesDrawn),
      ).toBe(false);
      await expect(shownEntry(page).getByRole("tab", { selected: true })).toHaveText(
        `${chart.key} ${chart.title}`,
      );
    });

    await test.step("it leads back to the task, whose row says it is open and shows it again", async () => {
      await pressKey(shownEntry(page).locator("[data-terminal-task]"), "Enter");
      await expect(recordCard(page)).toHaveAttribute("data-task-record", chart.id);
      await expect(copyRow(page)).toContainText(chart.worktreeDir);
      await expect(copyRow(page).locator("[data-record-terminal-open]")).toHaveText(
        m.recordTerminalIsOpen(),
      );
      await expect(copyButton(page)).toHaveText(m.recordTerminalShow());
      await open(launched);
      await typing(page);
      await expect(screen(page)).toContainText("ready-1");
      await open(launched);
      await expect(recordCard(page)).toHaveAttribute("data-task-record", chart.id);
      await open(launched);
      await typing(page);
      expect(await listed(page)).toHaveLength(2);
      await run(page, "exit");
      await expect.poll(async () => (await listed(page)).length).toBe(1);
    });

    await test.step("with it ended, the row offers to open one again", async () => {
      await openRecord(page, chart.key, chart.id);
      await expect(copyRow(page).locator("[data-record-terminal-open]")).toHaveCount(0);
      await expect(copyButton(page)).toHaveText(m.recordTerminalOpenHere());
      await pressKey(copyButton(page), "Enter");
      await typing(page);
      await run(page, "sleep 600");
      await expect(shown(page).locator("[data-terminal-running]")).toContainText("sleep");
    });

    await test.step("each open task's copy is a place, and one that closes leaves the list", async () => {
      await fresh(launched);
      await expect(taskRow(page, tide.id)).toContainText(`${tide.key} ${tide.title}`);
      await expect(taskRow(page, tide.id)).toContainText(tide.worktreeDir);
      await expect(taskRow(page, chart.id)).toBeVisible();
      await expect(taskRows(page)).toHaveCount(2);
      await page.evaluate((id) => window.infinitary.task.closeDone(id), tide.id);
      await expect(taskRows(page)).toHaveCount(1);
      await openRow(page, chart.id);
      await expect
        .poll(async () => (await listed(page)).map(({ task }) => task?.id))
        .toEqual([undefined, chart.id, chart.id]);
    });

    await test.step("the task closes at once, ends its two terminals and says how many", async () => {
      await openRecord(page, chart.key, chart.id);
      await pressKey(recordCard(page).locator("[data-record-close-done]"), "Enter");
      await pressKey(recordCard(page).locator("[data-record-close-done-confirm]"), "Enter");
      await expect
        .poll(async () => (await listed(page)).map(({ computer, home }) => ({ computer, home })), {
          timeout: 15_000,
        })
        .toEqual([{ computer: TERMINAL_HOME_ID, home: true }]);
      const computer = (await listed(page))[0]?.name ?? "";
      await expandDock(page, "activity");
      await expect(
        feedLine(page, m.feedTaskTerminalsClosed({ count: 2, task: chart.key, computer })),
      ).toHaveCount(1);
      await runFromSearch(launched.app, page, "terminal.open");
      await typing(page);
      await run(page, "echo still-$((1))-here");
      await expect(screen(page)).toContainText("still-1-here");
    });
  } finally {
    await launched.close();
  }
});

test("work in a container says where it runs and opens no terminal", async () => {
  test.setTimeout(90_000);
  const userDataDir = scratchDir("infinitary-task-terminal-");
  const task = seeded(userDataDir, (tasks) => {
    const { id } = seedTask(tasks, {
      id: "boxed",
      title: "Try it in a container",
      status: "queued",
    });
    tasks.placement.settleRunsIn(id, { runsIn: "docker" });
    tasks.starts.dispatch(id, {
      workspace: { repoDir: "", worktreeDir: join(userDataDir, "worktrees", id), branch: id },
      accountId: null,
      assignee: "crewmate",
    });
    tasks.turns.setActivity(id, "idle");
    const record = tasks.get(id);
    if (!record) throw new Error("The seeded task is gone");
    return record;
  });
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = launched;
  try {
    const why = m.terminalTaskRunsIn({ task: task.key, where: "Docker" });
    await openRecord(page, task.key, task.id);
    await expect(copyRow(page)).toHaveText(why);
    await expect(copyButton(page)).toHaveCount(0);
    await open(launched);
    await expect(refusal(page)).toHaveText(why);
    await expect(taskRow(page, task.id)).toHaveAttribute("aria-disabled", "true");
    await expect(taskRow(page, task.id)).toHaveText(why);
    expect(await listed(page)).toEqual([]);
  } finally {
    await launched.close();
  }
});

test("the task's Activity says one opened, and its crewmate reads that at its next turn and nothing typed or shown", async () => {
  test.setTimeout(150_000);
  const userDataDir = scratchDir("infinitary-task-terminal-");
  const launched = await launchApp({ userDataDir, withMockProvider: true, env: SHORT_TICK });
  const { page } = launched;
  const [typed, seen] = ["typed-41be", "seen-9f03"];
  const title = "write a short note on the harbour wall";
  const crewmates = () =>
    (launched.mockProvider?.requestBodies() ?? []).filter(
      (body) => !body.includes(FIRSTMATE_PERSONA) && body.includes(title),
    );
  try {
    await askFirstmate(page, `${SPAWN_PROMPT_MARKER} ${title}`);
    const key = await taskKey(page, title);
    await expect(reportLine(page, key)).toBeVisible({ timeout: 30_000 });
    const task = await page.evaluate(
      async (wanted) =>
        (await window.infinitary.tasks.board()).tasks.find((each) => each.key === wanted),
      key,
    );
    if (!task) throw new Error(`No task ${key}`);
    await expect
      .poll(async () =>
        page.evaluate(
          async (id) =>
            (await window.infinitary.tasks.board()).tasks.find((each) => each.id === id)?.activity,
          task.id,
        ),
      )
      .toBe("idle");
    const before = crewmates().length;

    await test.step("one line for each terminal opened, and no turn for it", async () => {
      await openRecord(page, key, task.id);
      await open(launched);
      await typing(page);
      await run(page, `: ${typed}; echo seen-$((9))f03`);
      await expect(screen(page)).toContainText(seen);
      const name = (await listed(page))[0]?.name ?? "";
      await expect(
        feedLine(page, m.feedTaskTerminalOpened({ task: key, name, where: "" })),
      ).toHaveCount(1);
      await openRecord(page, key, task.id);
      await showTabByKeys(page, "activity");
      await expect(
        recordFrame(page)
          .locator('[data-record-section="timeline"] [data-record-event="note"]')
          .filter({ hasText: m.recordNoteTerminalOpened({ computer: name, where: "" }) }),
      ).toHaveCount(1);
      expect(crewmates()).toHaveLength(before);
    });

    await test.step("its next turn carries the fact once, and none of the terminal's words", async () => {
      const computer = (await listed(page))[0]?.name ?? "";
      const fact = renderWake({ facts: { kind: "task-terminal-opened", computer } });
      const line = "Name the wall's mason too";
      await openRecord(page, key, task.id);
      await showTabByKeys(page, "crewmate");
      const field = crewComposer(crewmateView(page, task.id));
      await focusOn(field);
      await typeInto(field, line);
      await page.keyboard.press("Enter");
      await expect.poll(() => crewmates().at(-1), { timeout: 30_000 }).toContain(line);
      const told = providerMessages(crewmates().at(-1) as string)
        .map(({ text }) => text)
        .join("\n");
      expect(told.split(fact)).toHaveLength(2);
    });
  } finally {
    await launched.close();
  }
  for (const words of [typed, seen]) {
    for (const body of launched.mockProvider?.requestBodies() ?? [])
      expect(body).not.toContain(words);
    expect(filesHolding(userDataDir, words)).toEqual([]);
  }
});

test("a task on another computer opens its terminal there, and none here while that computer is away", async () => {
  test.setTimeout(150_000);
  const userDataDir = scratchDir("infinitary-task-terminal-");
  const dataDir = realpathSync(scratchDir("infinitary-task-terminal-computer-"));
  let launched = await launchApp({ userDataDir, withMockProvider: true });
  let stop = async () => {};
  const { HOME } = process.env;
  try {
    const invite = await launched.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "work" }),
    );
    const joined = await joinHome({
      text: invite.link,
      dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      device: { name: BOX_NAME, user: BUILDER },
      timeoutMs: 5_000,
    });
    if (!joined.ok) throw new Error(joined.reason);
    const box = joined.grant.deviceId;
    await launched.close();
    const folder = join(dataDir, "worktrees", "afar");
    mkdirSync(folder, { recursive: true });
    const task = seeded(userDataDir, (tasks) =>
      seedTask(tasks, {
        id: "afar",
        title: "Dredge the channel",
        status: "idle",
        deviceId: box,
        branch: "afar",
        worktreeDir: folder,
        sessionFile: "placed-afar.jsonl",
      }),
    );
    launched = await launchApp({ userDataDir, withMockProvider: true });
    const { page } = launched;
    // That computer's service runs in this process, and its shells start in this process's home.
    process.env.HOME = scratchDir("infinitary-task-terminal-computer-home-");
    const started = startHelper({ dataDir, say: () => {}, retryMs: [50], log: () => {} });
    if (!started.ok) throw new Error(started.reason);
    stop = async () => started.run.stop();
    await expect
      .poll(() => started.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
      .toBe("in-reach");

    await test.step("the key opens it there", async () => {
      await openRecord(page, task.key, task.id);
      await expect(copyRow(page)).toContainText(BOX_NAME);
      await expect(copyButton(page)).toHaveText(m.recordTerminalOpenHere());
      await open(launched);
      await typing(page);
      // That computer's service runs in this test's own process.
      await run(page, 'echo "by $PPID" ready-$((1))');
      await expect(screen(page)).toContainText(`by ${process.pid} ready-1`);
      expect(await listed(page)).toMatchObject([{ computer: box, folder, task: { id: task.id } }]);
      await run(page, "exit");
      await expect.poll(() => listed(page)).toEqual([]);
    });

    await test.step("away, it says so and opens nothing here", async () => {
      await stop();
      stop = async () => {};
      await openRecord(page, task.key, task.id);
      await open(launched);
      await expect(refusal(page)).toContainText(BOX_NAME);
      expect(await listed(page)).toEqual([]);
    });
  } finally {
    await stop();
    process.env.HOME = HOME;
    await launched.close();
  }
});
