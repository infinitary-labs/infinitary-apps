import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Frame, type Locator, type Page, test } from "@playwright/test";
import { appPathsFor } from "../../src/core/paths";
import { ActivityStore } from "../../src/core/storage/activityStore";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { Card } from "../../src/shared/cards";
import { scratchDir } from "../helpers/scratchDirs";
import { bodyIn, cardBodyElement, panelBody, panelElement } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { windowShot } from "./pictures";
import { activityFrame, expandDock, newestFeedLine } from "./rails";
import { cardScroller, showCard } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import { boardEntry, openBoardButton } from "./taskBoard";

/**
 * The approved plan of INF-18568, part 1, and outside requests #807 and
 * #1358: one bar, 3 px at rest and 8 px under the pointer in a 12 px strip,
 * with no track and no arrow buttons, wherever the system's bars take room.
 * Data: seeded cards, tasks and feed lines, and the person's own panels.
 * Linux draws bars that take room; a Mac is told to with its own setting,
 * given to this app alone.
 */
const MAC = process.platform === "darwin";
const TITLE = "Harbor survey: what the soundings say";

/** The approved strip, bar and pointer widths, in CSS px. */
const STRIP = 12;
const AT_REST = 3;
const POINTED = 8;
/** The plan's own measure of a bar a mouse can take. */
const GRAB = 9;

function seedPanel(userDataDir: string, id: string, x: "left" | "right", body: string): void {
  const dir = join(appPathsFor(userDataDir).personalWorkspaceDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ title: id, placement: { x, y: "top" }, presence: { always: true } }),
  );
  writeFileSync(
    join(dir, "panel.tsx"),
    `export default function Panel() {\n  return ${body};\n}\n`,
  );
}

const LINES = `Array.from({ length: 24 }, (_, i) => <p key={i} style={{ margin: "0 0 12px" }}>{"Harbor headline " + (i + 1)}</p>)`;

async function launchHarbor(bars?: "Always"): Promise<LaunchedApp> {
  const userDataDir = scratchDir("infinitary-scroll-bars-");
  seedPanel(userDataDir, "news", "right", `<div>{${LINES}}</div>`);
  seedPanel(userDataDir, "notes", "left", `<div>{${LINES}}</div>`);
  seedPanel(
    userDataDir,
    "songs",
    "right",
    `<div data-songs="" style={{ height: 140, overflowY: "auto" }}>{${LINES}}</div>`,
  );
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  for (let i = 1; i <= 18; i++)
    seedTask(tasks, {
      id: `chart-${i}`,
      title: `Chart task ${i}`,
      status: "queued",
      startPolicy: "on-request",
    });
  const feed = new ActivityStore(db);
  for (let i = 1; i <= 20; i++) feed.record({ kind: "info", text: `Sounding ${i}` });
  const card: Card = {
    id: "card-soundings",
    author: "crewmate",
    meta: "crewmate",
    priority: 30,
    title: TITLE,
    body: Array.from({ length: 24 }, (_, i) => `<p>${i + 1}. The boat read the channel.</p>`).join(
      "",
    ),
    status: "ready",
    createdAt: Date.now(),
    actions: [],
  };
  new CardStore(db).upsert(card);
  db.close();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    args: MAC && bars ? ["-AppleShowScrollBars", bars] : [],
  });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1440, height: 900 });
  await showCard(page, TITLE);
  for (const id of ["news", "notes", "songs"])
    await expect(panelBody(page, id).locator("p").last()).toBeAttached({ timeout: 30_000 });
  await expandDock(page, "activity");
  await expect(newestFeedLine(page)).toBeVisible();
  return launched;
}

const railBody = (page: Page, id: string) =>
  page.locator(`[data-side-panel="${id}"] [data-side-panel-body]`);

/** The width each scrolling place gives its bar, in the window and every page in it. */
async function barsDrawn(page: Page): Promise<{ place: string; bar: number }[]> {
  const read = (frame: Frame) =>
    frame.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("*")].flatMap((el) => {
        const style = getComputedStyle(el);
        if (!/auto|scroll/.test(style.overflowY) || el.scrollHeight <= el.clientHeight) return [];
        if (!el.clientHeight || style.scrollbarWidth === "none") return [];
        const borders =
          Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.borderRightWidth);
        const name = [...el.attributes].find((at) => at.name.startsWith("data-"))?.name;
        return [{ place: name ?? el.tagName, bar: el.offsetWidth - el.clientWidth - borders }];
      }),
    );
  return (await Promise.all(page.frames().map(read))).flat();
}

type Edge = "left" | "right" | "window left" | "window right";

/** Where a bar's strip starts: an edge of its scroller, or the window's own edge beside it. */
async function stripAt(page: Page, scroller: Locator, edge: Edge) {
  const box = await scroller.boundingBox();
  if (!box) throw new Error("The scroller has no box");
  const outer = {
    left: box.x,
    right: box.x + box.width,
    "window left": 0,
    "window right": await page.evaluate(() => window.innerWidth),
  }[edge];
  return { outer, right: edge.endsWith("right"), y: box.y, height: box.height };
}

/**
 * How many pixels the bar draws from its strip's outer edge, and whether the
 * rest of the strip is clear, `at` px down it; under 0, up from its foot.
 */
async function strip(page: Page, scroller: Locator, edge: Edge, at: number) {
  const { outer, right, y, height } = await stripAt(page, scroller, edge);
  const clip = {
    x: right ? outer - STRIP : outer,
    y: at < 0 ? y + height + at : y + at,
    width: STRIP,
    height: 2,
  };
  const png = (await page.screenshot({ clip, scale: "css" })).toString("base64");
  const row = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas to read the picture with");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, 1).data;
    return Array.from({ length: image.width }, (_, x) =>
      [...pixels.slice(x * 4, x * 4 + 3)].join(","),
    );
  }, png);
  // Outermost pixel first, whichever edge the bar stands on.
  const inward = right ? row.reverse() : row;
  const ground = inward[STRIP - 1] ?? "";
  const drawn = inward.indexOf(ground);
  return { drawn, clear: inward.slice(drawn).every((pixel) => pixel === ground) };
}

/** Drags the bar from `GRAB` px inside its outer edge and answers whether the place scrolled. */
async function dragScrolls(
  page: Page,
  scroller: Locator,
  edge: Edge,
  from: "top" | "bottom" = "top",
): Promise<boolean> {
  const { outer, right, y, height } = await stripAt(page, scroller, edge);
  const x = right ? outer - GRAB : outer + GRAB;
  const start = from === "top" ? y + 12 : y + height - 12;
  const before = await scroller.evaluate((el) => el.scrollTop);
  await page.mouse.move(x, start);
  await page.mouse.down();
  await page.mouse.move(x, start + (from === "top" ? 60 : -60), { steps: 6 });
  await page.mouse.up();
  return (await scroller.evaluate((el) => el.scrollTop)) !== before;
}

test("every scrolling place draws the one bar, and each is dragged from inside its strip", async () => {
  const launched = await launchHarbor("Always");
  try {
    const { app, page } = launched;
    const news = railBody(page, "news");
    const notes = railBody(page, "notes");
    await page.mouse.move(720, 20);
    const home = await barsDrawn(page);
    expect(home.map(({ place }) => place).sort()).toEqual([
      "data-card-body",
      "data-feed-scroller",
      "data-side-panel-body",
      "data-side-panel-body",
      "data-songs",
    ]);
    expect(home.filter(({ bar }) => bar !== STRIP)).toEqual([]);
    // The bar at rest, with clear ground beside it and no arrow button at the strip's foot.
    for (const [scroller, side] of [
      // A side panel's bar stands on the window's own edge.
      [news, "window right"],
      [notes, "window left"],
      [cardScroller(page), "right"],
    ] as const) {
      expect(await strip(page, scroller, side, 20)).toEqual({ drawn: AT_REST, clear: true });
      expect(await strip(page, scroller, side, -6)).toEqual({ drawn: 0, clear: true });
    }
    await windowShot(page, test.info().outputPath("evidence", "home.png"));
    const { outer, y } = await stripAt(page, news, "window right");
    await page.mouse.move(outer - GRAB, y + 40);
    await expect
      .poll(() => strip(page, news, "window right", 20))
      .toEqual({ drawn: POINTED, clear: true });
    await windowShot(page, test.info().outputPath("evidence", "pointer.png"));

    expect(await dragScrolls(page, news, "window right")).toBe(true);
    expect(await dragScrolls(page, notes, "window left")).toBe(true);
    expect(await dragScrolls(page, cardScroller(page), "right")).toBe(true);
    const songs = panelBody(page, "songs").locator("[data-songs]");
    expect(await dragScrolls(page, songs, "right")).toBe(true);
    // Activity rests on its newest line, its bar on the rail at the lines' start.
    const feed = activityFrame(page).locator("[data-feed-scroller]");
    expect(await dragScrolls(page, feed, "left", "bottom")).toBe(true);

    // Given less room than its list, Activity's body scrolls too, and still shows one bar (#807).
    await resizeWindow(app, page, { width: 1440, height: 640 });
    const activity = railBody(page, "activity");
    await expect
      .poll(() => activity.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0);
    expect(await activity.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)).toBe(0);
    await windowShot(page, test.info().outputPath("evidence", "short-window.png"));

    await resizeWindow(app, page, { width: 1440, height: 900 });
    await openBoardButton(page).click();
    const board = boardEntry(page).locator("[data-board-body]");
    await expect(board).toBeVisible();
    await expect
      .poll(async () => (await barsDrawn(page)).filter(({ place }) => place === "data-board-body"))
      .toEqual([{ place: "data-board-body", bar: STRIP }]);
    await windowShot(page, test.info().outputPath("evidence", "board.png"));

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Keyboard", exact: true }).click();
    const settings = page.locator('[data-screen-label="Settings"]');
    await page.mouse.move(720, 20);
    expect(await strip(page, settings, "right", 20)).toEqual({ drawn: AT_REST, clear: true });
    expect(await dragScrolls(page, settings, "right")).toBe(true);
    await windowShot(page, test.info().outputPath("evidence", "settings.png"));
  } finally {
    await launched.close();
  }
});

test("a right-to-left language mirrors a card's bar and keeps each rail's on its window edge", async () => {
  const launched = await launchHarbor("Always");
  try {
    const { page } = launched;
    await page.evaluate(async () =>
      window.infinitary.settings.setAppearance({
        ...(await window.infinitary.settings.getAppearance()),
        language: "ar",
      }),
    );
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(bodyIn(page.locator('[data-side-panel="notes"]')).locator("html")).toHaveAttribute(
      "dir",
      "rtl",
    );
    await page.mouse.move(720, 20);
    for (const [scroller, side] of [
      [cardScroller(page), "left"],
      [railBody(page, "news"), "window right"],
      [railBody(page, "notes"), "window left"],
    ] as const) {
      await expect
        .poll(() => strip(page, scroller, side, 20))
        .toEqual({ drawn: AT_REST, clear: true });
      expect(await dragScrolls(page, scroller, side)).toBe(true);
      await page.mouse.move(720, 20);
    }
    // What a left panel holds keeps the language's direction, though its bar is at the left.
    await expect(railBody(page, "notes").locator("> *").first()).toHaveCSS("direction", "rtl");
    await windowShot(page, test.info().outputPath("evidence", "right-to-left.png"));
  } finally {
    await launched.close();
  }
});

// The plan's open question: a mouse plugged in while the app runs. macOS then
// has every app read again which bars it prefers; the notice System Settings
// sends for that, with this app's own setting, stands in for the mouse.
test("a Mac whose bars hide keeps them, and the one bar comes and goes with a mouse", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(process.platform !== "darwin", "Only a Mac's bars hide");
  const launched = await launchHarbor();
  try {
    const { app, page } = launched;
    const widths = async () => [...new Set((await barsDrawn(page)).map(({ bar }) => bar))];
    const content = () =>
      Promise.all(
        [panelElement(page, "news"), cardBodyElement(page, TITLE)].map((frame) =>
          frame.boundingBox(),
        ),
      );
    const say = (style: "Always" | "WhenScrolling") =>
      app.evaluate(({ systemPreferences }, value) => {
        // Registered, never set: this app's memory holds it and no preference file does.
        systemPreferences.registerDefaults({ AppleShowScrollBars: value });
        systemPreferences.postNotification("AppleShowScrollBarsSettingChanged", {}, true);
      }, style);
    await say("WhenScrolling");
    await expect.poll(widths).toEqual([0]);
    const places = await content();
    await windowShot(page, test.info().outputPath("evidence", "hiding-bars.png"));
    await say("Always");
    await expect.poll(widths).toEqual([STRIP]);
    // The strip stands in padding that was there, so nothing a person reads moved.
    expect(await content()).toEqual(places);
    await windowShot(page, test.info().outputPath("evidence", "mouse-plugged-in.png"));
    await say("WhenScrolling");
    await expect.poll(widths).toEqual([0]);
  } finally {
    await launched.close();
  }
});
