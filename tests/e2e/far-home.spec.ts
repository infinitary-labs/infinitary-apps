import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { buildPairingLink, parsePairingLink } from "../../src/shared/devices";
import { DROPPED_BEFORE_START_ACTIVITY } from "../../src/shared/recordDrop";
import { scratchDir } from "../helpers/scratchDirs";
import { slowLink } from "../helpers/slowLink";
import { type LaunchedApp, launchApp } from "./launch";
import { holdPointer } from "./layout";
import {
  atRest,
  expandDock,
  expectRecordBody,
  hideRecord,
  nowRow,
  openGroup,
  pressRow,
  RECORD_FRAME_SELECTOR,
  recordCard,
  recordFrame,
  showRecordTab,
} from "./rails";
import { REFUSAL, refuseNext, releaseSave } from "./settings";
import { cardLeave, shownCard, shownEntry, stageAtRest } from "./stack";

/**
 * Issue #2441, "Window clicks wait for the home, so the app feels slow when it
 * is far away": "opening tasks in the side panel, should not wait for a round
 * trip before they respond". The link stops carrying the home's bytes down
 * before the press, so whatever the window then shows it shows without the
 * home's answer, on a machine of any speed. #3286's reviews: "the record grows
 * as its parts arrive, so nothing may move away under a press", and "let the
 * record change its size once, not twice".
 */

const TASKS = [
  {
    id: "door",
    title: "Repaint the harbour office door",
    goal: "Sand the old paint off the door and its frame, prime both, and give them two coats of the blue the harbour's boats wear, one dry day apart, before the spring tide brings the first visitors.",
  },
  {
    id: "buoys",
    title: "Repaint the channel buoys",
    goal: "Repaint the six channel buoys in the agreed red and green, one side of the channel at a time, so that one side is always marked.",
  },
  {
    id: "lamp",
    title: "Replace the lamp on the outer mark",
    goal: "Take the spare lamp out at slack water, fit it, and stay until it has flashed through one whole cycle.",
  },
] as const;
const NOTE = "Soundings filed for the outer channel";
const FAST = 64 * 1024 * 1024;
/** A record that was ready leaves these in this order (docs/renderer.md, "Timing marks"). */
const STAGE_MARKS = ["stage:drawn", "stage:visible"];

function seedHome() {
  const dir = scratchDir("infinitary-far-home-");
  const db = openDatabase(dir);
  const tasks = new TaskService({ db, strict: true });
  const [door, buoys, lamp] = TASKS.map(
    (task) => seedTask(tasks, { ...task, status: "queued", startPolicy: "on-request" }).key,
  ) as [string, string, string];
  // Another card is in front, so the record opens at that card's height and grows from it.
  new CardStore(db).upsert({
    id: "note",
    title: NOTE,
    author: "firstmate",
    meta: "First mate",
    status: "ready",
    priority: 50,
    createdAt: Date.now(),
    body: "<p>The tide turns at noon, so the boat waits off the outer mark until then.</p>",
    actions: [],
  });
  db.close();
  return { dir, door, buoys, lamp };
}

/** Every height the shown record has while it is in sight, by the frame, until `stop`. */
async function watchHeights(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { heights: number[]; watching: boolean };
    w.heights = [];
    w.watching = true;
    const look = () => {
      const shell = document.querySelector<HTMLElement>("[data-card-presentation]");
      const entry = shell?.querySelector<HTMLElement>(':scope > [data-stage-entry="shown"]');
      if (shell && entry && Number(getComputedStyle(entry).opacity) > 0)
        if (w.heights.at(-1) !== shell.offsetHeight) w.heights.push(shell.offsetHeight);
      if (w.watching) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { heights: number[]; watching: boolean };
      w.watching = false;
      return w.heights;
    });
}

test("a window far from its home opens a task's record at the press, and fills it in once the home answers", async () => {
  const { dir, door, buoys, lamp } = seedHome();
  const opened: LaunchedApp[] = [];
  let link: Awaited<ReturnType<typeof slowLink>> | undefined;
  try {
    const home = await launchApp({
      userDataDir: dir,
      withMockProvider: true,
      env: { INFINITARY_DEVICE_NAME: "Harbour" },
    });
    opened.push(home);
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    // `also` names the home's other addresses, which would pass the slowed link by.
    const { also: _also, ...invited } = parsePairingLink(invite.link);
    const slowed = await slowLink(invited.at, FAST);
    link = slowed;
    const far = await launchApp({
      env: { INFINITARY_DEVICE_NAME: "Outpost" },
      gpuBenchmarking: true,
    });
    opened.push(far);
    const { page } = far;
    // Joining starts the window over, so its answer may never return to this page.
    await page.evaluate(
      (text) => void window.infinitary.devices.join(text),
      buildPairingLink({ ...invited, at: slowed.at }),
    );
    await expect(page.locator("[data-remote-control]")).toHaveAttribute("data-freshness", "live", {
      timeout: 60_000,
    });
    await expandDock(page, "now");
    await openGroup(page, "backlog");
    for (const key of [door, buoys, lamp]) await nowRow(page, key).waitFor();
    await expect(shownCard(page, NOTE)).toBeVisible();

    slowed.slowTo(0);
    await page.evaluate((marks) => {
      for (const mark of marks) performance.clearMarks(mark);
    }, STAGE_MARKS);
    await pressRow(page, door);
    await expect(nowRow(page, door)).toHaveAttribute("data-now-selected", "");
    await expect(shownEntry(page)).toHaveCSS("opacity", "1");
    expect(
      await page.evaluate(
        (marks) =>
          performance.getEntriesByType("mark").find(({ name }) => marks.includes(name))?.name,
        STAGE_MARKS,
      ),
      "the record is ready, not shown by the end of the stage's wait for it",
    ).toBe("stage:drawn");
    await expect(recordCard(page).locator("[data-record-title]")).toHaveText(TASKS[0].title);
    await expect(recordCard(page).locator("[data-record-skeleton]")).toBeVisible();

    const skeleton = recordCard(page).locator("[data-record-skeleton]");
    const bodyDrawn = page.locator(`${RECORD_FRAME_SELECTOR}[data-frame-drawn]`);
    const keyLink = recordCard(page).locator("[data-record-key] [data-task-key]");
    await atRest(page, keyLink);
    const at = await keyLink.boundingBox();
    if (!at) throw new Error("the record's key is not on screen");
    await keyLink.evaluate((link) =>
      document.addEventListener(
        "click",
        (e) => link.toggleAttribute("data-clicked", link.contains(e.target as Node)),
        { capture: true, once: true },
      ),
    );
    const letGoOfKey = await holdPointer(page, keyLink);
    slowed.slowTo(FAST);
    await expect(bodyDrawn).toBeAttached();
    await atRest(page, keyLink);
    expect(await keyLink.boundingBox(), "the pressed key stays under the pointer").toEqual(at);
    await letGoOfKey();
    await expect(keyLink, "the release clicks the key it was pressed on").toHaveAttribute(
      "data-clicked",
      "",
    );
    await expectRecordBody(page);
    await expect(skeleton).toHaveCount(0);
    // Let go, the card takes the height the press held back, about its own centre.
    await expect.poll(async () => (await keyLink.boundingBox())?.y).toBeLessThan(at.y);
    // The card grew with its details: nothing of them is left past its edge.
    const body = recordCard(page).locator("[data-card-body]");
    await expect
      .poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeLessThanOrEqual(1);

    // On an empty stage no other card's height is in play, only the record's own.
    await hideRecord(page).click();
    await expect(shownCard(page, NOTE)).toBeVisible();
    await stageAtRest(page);
    await cardLeave(page).click();
    await expect(page.locator("[data-stage-entry]")).toHaveCount(0);
    slowed.slowTo(0);
    const heights = await watchHeights(page);
    await pressRow(page, buoys);
    await expect(skeleton).toBeVisible();
    await stageAtRest(page);
    slowed.slowTo(FAST);
    await expect(bodyDrawn).toBeAttached();
    await expect(skeleton).toHaveCount(0);
    await stageAtRest(page);
    expect(await heights(), "its height over the skeleton, then the one it keeps").toHaveLength(2);

    // "A record already shown keeps its facts when a later read of it fails" (TaskRecord.prompt.md),
    // its Activity lines among them, until one answers.
    await showRecordTab(page, "activity");
    const lines = recordFrame(page).locator("[data-record-timeline]");
    await expect(lines).toBeVisible();
    await recordFrame(page)
      .locator("[data-record-content]")
      .evaluate((content) => {
        const gone = () => content.toggleAttribute("data-went-away", true);
        new MutationObserver(gone).observe(content, { attributeFilter: ["hidden"] });
      });
    await refuseNext(far.app, "inf:tasks:detail", false, REFUSAL, true);
    await home.page.evaluate(() => window.infinitary.task.pin("buoys", true));
    await releaseSave(far.app);
    const nothingElse = { parts: [], waiting: [], underway: [] };
    await home.page.evaluate(
      (review) => window.infinitary.task.run("buoys", "drop-task", review),
      nothingElse,
    );
    await expect(lines).toContainText(DROPPED_BEFORE_START_ACTIVITY);
    await expect(
      recordFrame(page).locator("[data-record-content]"),
      "the lines never left while the read failed",
    ).not.toHaveAttribute("data-went-away");

    slowed.slowTo(0);
    await pressRow(page, lamp);
    await expect(recordCard(page)).toHaveAttribute("data-task-record", "lamp");
    await expect(skeleton).toBeVisible();
    await stageAtRest(page);
    const letGoOfHide = await holdPointer(page, hideRecord(page));
    slowed.slowTo(FAST);
    await expect(bodyDrawn).toBeAttached();
    await letGoOfHide();
    await expect(recordCard(page), "the release hides the record").toHaveAttribute(
      "data-task-record",
      "buoys",
    );
  } finally {
    for (const app of opened.reverse()) await app.close();
    await link?.close();
  }
});
