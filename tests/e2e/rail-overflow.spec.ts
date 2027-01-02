import { expect, type Locator, type Page, test } from "@playwright/test";
import { panelSlot } from "@shared/panelArrangement";
import type { PanelMountState } from "@shared/personal/mounts";
import { surfaceWord } from "../../src/core/personal/panelMounts";
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody } from "./frames";
import { leaveSettings } from "./handoverCards";
import { askFirstmate, mateBubble } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { expectClearOf, resizeWindow } from "./layout";
import { movePanelTo } from "./panelLayout";
import { READING_LIST, seedClockPanels, seedReadingListPanel } from "./personalFixtures";
import { promptInput } from "./prompt";
import { latestContext } from "./providerRequest";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

const cities = [
  { title: "Tokyo", zone: "Asia/Tokyo" },
  { title: "London", zone: "Europe/London" },
  { title: "Paris", zone: "Europe/Paris" },
  { title: "Sydney", zone: "Australia/Sydney" },
  { title: "New York", zone: "America/New_York" },
];

/**
 * Moves the five clocks to `side` through the layout's real owner, New York
 * at its foot and the rest at its top, in their order.
 */
async function moveClocks(page: Page, side: "left" | "right"): Promise<void> {
  for (const index of cities.keys())
    await movePanelTo(page, `clock-${index}`, { x: side, y: index === 4 ? "bottom" : "top" });
}

/**
 * Whether `panel` lies whole in the room its rail shows: the left rail's
 * box, whose bands are margins, or the right rail's between its padding.
 */
function inView(panel: Locator): Promise<boolean> {
  return panel.evaluate((node) => {
    const rail = node.parentElement;
    if (!rail) return false;
    const style = getComputedStyle(rail);
    const box = rail.getBoundingClientRect();
    const at = node.getBoundingClientRect();
    return (
      at.top >= box.top + Number.parseFloat(style.paddingTop) - 1 &&
      at.bottom <= box.bottom - Number.parseFloat(style.paddingBottom) + 1
    );
  });
}

/** What the rail draws each clock as: gathered into More, folded to its header, or drawn. */
async function drawnAs(page: Page): Promise<Record<string, PanelMountState>> {
  return Object.fromEntries(
    await page
      .locator('[data-side-panel^="clock-"]')
      .evaluateAll((nodes) =>
        nodes.map((node) => [
          node.getAttribute("data-side-panel") ?? "",
          (node as HTMLElement).hidden
            ? "gathered"
            : node.hasAttribute("data-side-panel-folded")
              ? "folded"
              : "drawn",
        ]),
      ),
  ) as Record<string, PanelMountState>;
}

/**
 * INF-609, accepted direction B and write-move: five genuine personal clock
 * fixtures dock, fold, remain reachable by keys through More, and restore,
 * on the right rail, which keeps folding (the left one scrolls instead,
 * outside request #2822, as the last journeys here show).
 * Data: the existing clock skill fixture with five real cities/time zones.
 * Completion: body/header reachability, the More count of a stack collapsed
 * by hand, saved order after a relaunch and a taller window showing every
 * header again, each still collapsed. Platform: hermetic hidden
 * Electron with resizable content, no external account or native focus.
 * Shared resources: none beyond the default serial desktop lane.
 */
test("a crowded right rail folds, own expand pins, and a More pick survives relaunch", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-");
  seedClockPanels(userDataDir, cities);
  let launched: LaunchedApp = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page, app } = launched;
    await expect(page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {},
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    await moveClocks(page, "right");
    // The five-panel rule needs a window below the desktop's normal minimum.
    // Only this disposable window changes its minimum; production is untouched.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(app, page, { width: 1280, height: 500 });
    const sydney = page.locator('[data-rail="right"] [data-side-panel="clock-3"]');
    await expect(sydney.locator("[data-side-panel-body]")).toBeHidden();
    await pressKey(sydney.getByRole("button", { name: /Expand/ }), "Enter");
    await expect(sydney.locator("[data-side-panel-body]")).toBeVisible();
    const pinned = await page.evaluate(() => window.infinitary.settings.getLayout());
    expect(pinned.collapsedPanels["clock-3"]).toBe(false);
    // Then every clock collapsed by hand, in a window tall enough to show
    // them all: a stack of headers alone, which a short window gathers into More.
    await resizeWindow(app, page, { width: 1280, height: 1000 });
    for (const [index, city] of cities.entries()) {
      const clock = page.locator(`[data-rail="right"] [data-side-panel="clock-${index}"]`);
      await pressKey(clock.getByRole("button", { name: `Collapse ${city.title}` }), "Enter");
      await expect(clock.locator("[data-side-panel-body]")).toBeHidden();
    }
    const byHand = await page.evaluate(() => window.infinitary.settings.getLayout());
    expect(cities.map((_, index) => byHand.collapsedPanels[`clock-${index}`])).toEqual(
      cities.map(() => true),
    );
    await resizeWindow(app, page, { width: 1280, height: 320 });
    const more = page.locator('[data-rail="right"] [data-rail-more]');
    await expect(more).toBeVisible();
    const hiddenIds = await page
      .locator('[data-side-panel^="clock-"][hidden]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-side-panel")));
    expect(hiddenIds.length).toBeGreaterThanOrEqual(2);
    await expect(more.getByRole("button")).toContainText(String(hiddenIds.length));
    // The right rail's More row is the last part before the main message.
    await focusOn(more.getByRole("button"));
    await pressWindowKey(app, "F6");
    await expect(promptInput(page)).toBeFocused();
    await pressWindowKey(app, "F6", ["shift"]);
    await expect(more.getByRole("button")).toBeFocused();
    await pressKey(more.getByRole("button"), "Enter");
    await pressKey(page.getByRole("menu").getByRole("menuitem").first(), "ArrowDown");
    await expect(page.getByRole("menu").getByRole("menuitem").nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(more.getByRole("button")).toBeFocused();
    const beforePick = await page.evaluate(() => window.infinitary.settings.getLayout());
    expect(beforePick).toEqual(byHand); // Room never writes personal collapse/hide.
    await pressKey(more.getByRole("button"), "Enter");
    const menu = page.getByRole("menu");
    await expectClearOf(page, menu);
    await expect(menu.getByRole("menuitem")).toHaveCount(hiddenIds.length);
    const chosen = hiddenIds[0];
    if (!chosen) throw new Error("No hidden clock to choose");
    const chosenIndex = Number(chosen.slice("clock-".length));
    const city = cities[chosenIndex];
    if (!city) throw new Error("Unknown fixture clock");
    await pressKey(menu.getByRole("menuitem", { name: city.title, exact: true }), "Enter");
    await expect(page.locator(`[data-side-panel="${chosen}"]`)).toBeVisible();
    // INF-2344, captain: "Yes, to the end of its slot, saved in the layout
    // where you can see it." The pick is saved, and the panel sits at its
    // slot's end at the window's edge, on the right rail.
    const picked = async (on: typeof page) => {
      const layout = await on.evaluate(() => window.infinitary.settings.getLayout());
      const at = layout.arrangement && panelSlot(layout.arrangement, chosen);
      const ids = at && layout.arrangement ? layout.arrangement[at.slot.x][at.slot.y] : [];
      return {
        morePick: layout.morePick,
        rail: at?.slot.x,
        atEdge: at?.slot.y === "top" ? ids[0] === chosen : ids[ids.length - 1] === chosen,
      };
    };
    const kept = { morePick: chosen, rail: "right", atEdge: true };
    await expect.poll(() => picked(page)).toEqual(kept);
    await launched.close();
    launched = await launchApp({ userDataDir, withMockProvider: true });
    const restarted = launched.page;
    expect(await picked(restarted)).toEqual(kept);
    await resizeWindow(launched.app, restarted, { width: 1280, height: 1000 });
    await expect(restarted.locator("[data-rail-more]")).toHaveCount(0);
    for (const index of cities.keys()) {
      const clock = restarted.locator(`[data-rail="right"] [data-side-panel="clock-${index}"]`);
      await expect(clock.locator("header")).toBeVisible();
      await expect(clock.locator("[data-side-panel-body]")).toBeHidden();
    }
  } finally {
    await launched.close();
  }
});

/**
 * INF-21578: with every panel of a full right rail already expanded by hand,
 * the expand press on a folded one opens it and another folds in its place,
 * and a relaunch keeps that. Data: the same five clock fixtures, one of them
 * collapsed by hand. Completion: which bodies the rail draws after each press
 * and after the relaunch. Platform: hermetic hidden Electron with resizable
 * content. Shared resources: none beyond the default serial desktop lane.
 */
test("expanding a panel on a full right rail opens it when every other one was expanded by hand", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-expand-");
  seedClockPanels(userDataDir, cities);
  let launched: LaunchedApp = await launchApp({ userDataDir, withMockProvider: true });
  const body = (id: string) =>
    launched.page.locator(`[data-side-panel="${id}"] [data-side-panel-body]`);
  const expand = (id: string) =>
    pressKey(
      launched.page.locator(`[data-side-panel="${id}"]`).getByRole("button", { name: /Expand/ }),
      "Enter",
    );
  const shorten = async () => {
    // As in the journey above, only this disposable window drops its minimum.
    await launched.app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(launched.app, launched.page, { width: 1280, height: 500 });
  };
  try {
    await expect(launched.page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await launched.page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {
          "clock-3": false,
          "clock-2": true,
          "clock-1": false,
          "clock-0": false,
          "clock-4": false,
        },
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    await moveClocks(launched.page, "right");
    await shorten();
    await expect(body("clock-0")).toBeVisible();
    await expect(body("clock-3")).toBeHidden();
    // Folded for room, its saved choice already "expanded".
    await expand("clock-3");
    await expect(body("clock-3")).toBeVisible();
    await expect(launched.page.locator("[data-side-panel-folded]")).not.toHaveCount(0);
    // Collapsed by hand: its press is the newer one.
    await expand("clock-2");
    await expect(body("clock-2")).toBeVisible();
    await expand("clock-3");
    await expect(body("clock-3")).toBeVisible();
    await launched.close();
    launched = await launchApp({ userDataDir, withMockProvider: true });
    await shorten();
    await expect(launched.page.locator("[data-side-panel-folded]")).not.toHaveCount(0);
    await expect(body("clock-3")).toBeVisible();
  } finally {
    await launched.close();
  }
});

/**
 * INF-711: the first mate's surfaces list says which panels a short right
 * rail folded to their headers and which it gathered into its More row,
 * read from the window's own measure, so it never calls a panel drawn whose
 * body is out of sight; on the left rail, which scrolls instead (outside
 * request #2822), every panel is drawn. Data: the same five clock fixtures.
 * Completion: the first mate's next turn carries the window's answer for
 * each clock, set against what the rail draws at that moment. Platform:
 * hermetic hidden Electron with resizable content and the mock provider.
 * Shared resources: none beyond the default serial desktop lane.
 */
test("the first mate hears which panels a short right rail folded or gathered into More, and the left rail drew while scrolling", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-said-");
  seedClockPanels(userDataDir, cities);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page, app, mockProvider } = launched;
    if (!mockProvider) throw new Error("The journey needs the mock provider");
    await expect(page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {},
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    // As in the journey above, only this disposable window drops its minimum.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    // What the first mate hears of each clock, beside what the rail drew
    // just before and while it was asked.
    const hears = async (question: string, rail: "left" | "right") => {
      const onRail = await drawnAs(page);
      const before = mockProvider.requestBodies().length;
      await askFirstmate(page, question);
      const context = latestContext(mockProvider.requestBodies()[before] ?? "") as
        | { surfaces?: { panels?: { id: string; state: string }[] } }
        | undefined;
      const said = Object.fromEntries(
        (context?.surfaces?.panels ?? [])
          .filter((panel) => panel.id.startsWith("clock-"))
          .map((panel) => [panel.id, panel.state]),
      );
      expect(await drawnAs(page)).toEqual(onRail);
      expect(said).toEqual(
        Object.fromEntries(
          Object.entries(onRail).map(([id, state]) => [
            id,
            surfaceWord({ id, kind: "personal", version: null, state, rail, why: null }),
          ]),
        ),
      );
      return onRail;
    };
    await moveClocks(page, "right");
    await resizeWindow(app, page, { width: 1280, height: 320 });
    await expect(page.locator('[data-rail="right"] [data-rail-more]')).toBeVisible();
    const folding = await hears("Where are my clocks?", "right");
    expect(Object.values(folding)).toContain("gathered");
    expect(Object.values(folding)).toContain("folded");

    await moveClocks(page, "left");
    for (const index of cities.keys())
      await expect(
        page.locator(
          `[data-rail="left"] [data-side-panel="clock-${index}"] [data-side-panel-body]`,
        ),
      ).toBeVisible();
    await expect(page.locator('[data-rail="left"]')).toHaveAttribute("data-rail-scrolls", "");
    const scrolling = await hears("And now?", "left");
    expect(Object.values(scrolling)).toEqual(cities.map(() => "drawn"));
  } finally {
    await launched.close();
  }
});

/**
 * Outside request #2822: the left rail scrolls to the panels it cannot fit
 * instead of folding them to their headers, and each open one keeps its
 * full height, all of its page, even one taller than the four rows a
 * crowded right rail leaves a panel. Data: the same five clock fixtures and
 * a dozen-book reading list. Completion: no clock folded or gathered and no
 * panel body scrolling inside itself, the reading list taller than four
 * rows; the lowest clock brought into the rail's room by ⇧F6 from the
 * message box and by the wheel; and the rail no longer scrolling once a
 * window tall enough for every panel fits them, and scrolling again when it
 * is short; ⇧F6 back into the reading list, in a room shorter than it,
 * showing its header; and a held clock landing where the rail shows it
 * after the wheel scrolls the rail under the still pointer (the drop line
 * appears, and the saved order follows). Platform: hermetic hidden Electron
 * with resizable content. Shared resources: none beyond the default serial
 * desktop lane.
 */
test("the left rail scrolls to every open panel at its full height instead of folding them", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-scrolls-");
  seedClockPanels(userDataDir, cities);
  seedReadingListPanel(userDataDir);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page, app } = launched;
    await expect(page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {},
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    // As in the first journey, only this disposable window drops its minimum.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(app, page, { width: 1280, height: 500 });
    const rail = page.locator('[data-rail="left"]');
    const reading = rail.locator('[data-side-panel="reading"] [data-side-panel-body]');
    await expect(panelBody(page, "reading").getByText(READING_LIST[0])).toBeVisible();
    await expect(rail).toHaveAttribute("data-rail-scrolls", "");
    expect(Object.values(await drawnAs(page))).toEqual(cities.map(() => "drawn"));
    await expect(rail.locator("[data-side-panel-folded], [data-rail-more]")).toHaveCount(0);
    for (const body of await rail.locator("[data-side-panel-body]").all())
      expect(await body.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
    // A row per book: taller than the most the right rail's ladder gives a
    // crowded panel's body, its four-row minimum and a little more
    // (plugins/Rail.tsx), so a cap at four rows would show here.
    const tall = await reading.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        height: node.getBoundingClientRect().height,
        crowded:
          Number.parseFloat(style.getPropertyValue("--rail-body-min-height")) +
          Number.parseFloat(style.getPropertyValue("--space-4")),
      };
    });
    expect(tall.height).toBeGreaterThan(tall.crowded);

    const tokyo = page.locator('[data-side-panel="clock-0"]');
    const newYork = page.locator('[data-side-panel="clock-4"]');
    expect(await inView(tokyo)).toBe(true);
    expect(await inView(newYork)).toBe(false);
    // ⇧F6 from the message box goes to the rail's last panel and shows it.
    await focusOn(promptInput(page));
    await pressWindowKey(app, "F6", ["shift"]);
    await expect
      .poll(() => newYork.evaluate((node) => node.contains(document.activeElement)))
      .toBe(true);
    await expect.poll(() => inView(newYork)).toBe(true);
    // F6 on round to the first panel shows it again, and the wheel over a
    // panel scrolls back down to the last.
    await pressWindowKey(app, "F6");
    await pressWindowKey(app, "F6");
    await expect
      .poll(() => tokyo.evaluate((node) => node.contains(document.activeElement)))
      .toBe(true);
    await expect.poll(() => inView(tokyo)).toBe(true);
    expect(await inView(newYork)).toBe(false);
    const header = await tokyo.locator("header").boundingBox();
    if (!header) throw new Error("Tokyo's header is not drawn");
    await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => inView(newYork)).toBe(true);

    // A window taller by what the rail scrolls fits every panel whole.
    const past = await rail.evaluate((node) => node.scrollHeight - node.clientHeight);
    await resizeWindow(app, page, { width: 1280, height: 500 + Math.ceil(past) + 8 });
    await expect(rail).not.toHaveAttribute("data-rail-scrolls", "");
    for (const panel of await rail.locator(":scope > [data-side-panel]:not([hidden])").all())
      expect(await inView(panel)).toBe(true);
    await resizeWindow(app, page, { width: 1280, height: 500 });
    await expect(rail).toHaveAttribute("data-rail-scrolls", "");

    // In a window whose room is shorter than the reading list, ⇧F6 back from
    // New York into it shows its header, where focus enters it, not its end.
    const readingList = rail.locator('[data-side-panel="reading"]');
    const short = await readingList.evaluate((node) => {
      const room = node.parentElement?.clientHeight ?? 0;
      return node.getBoundingClientRect().height - room;
    });
    await resizeWindow(app, page, { width: 1280, height: 500 + Math.floor(short) - 40 });
    await focusOn(promptInput(page));
    await pressWindowKey(app, "F6", ["shift"]);
    await expect
      .poll(() => newYork.evaluate((node) => node.contains(document.activeElement)))
      .toBe(true);
    await pressWindowKey(app, "F6", ["shift"]);
    await expect
      .poll(() => readingList.evaluate((node) => node.contains(document.activeElement)))
      .toBe(true);
    await expect
      .poll(() =>
        readingList.evaluate((node) => {
          const room = node.parentElement?.getBoundingClientRect();
          const header = node.querySelector("[data-panel-handle]")?.getBoundingClientRect();
          return Boolean(
            room && header && header.top >= room.top - 1 && header.bottom <= room.bottom + 1,
          );
        }),
      )
      .toBe(true);

    // A panel held over the rail lands where the rail shows it once the
    // wheel scrolls the rail under the still pointer: London, held over
    // Paris's top, where it already is, lands above Sydney once Sydney's
    // top comes under the pointer.
    await resizeWindow(app, page, { width: 1280, height: 500 });
    await rail.evaluate((node) => node.scrollTo({ top: 0 }));
    const [london, paris, sydney] = await Promise.all([
      rail.locator('[data-side-panel="clock-1"] [data-panel-handle]').boundingBox(),
      rail.locator('[data-side-panel="clock-2"]').boundingBox(),
      rail.locator('[data-side-panel="clock-3"]').boundingBox(),
    ]);
    if (!london || !paris || !sydney) throw new Error("A clock is not on the rail");
    const to = { x: paris.x + paris.width / 2, y: paris.y + 4 };
    await page.mouse.move(london.x + 24, london.y + london.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await expect(page.locator("[data-panel-drag-ghost]")).toBeVisible();
    const line = page.locator("[data-panel-drop-line]");
    await expect(line).toBeHidden();
    await page.mouse.wheel(0, sydney.y - paris.y);
    await expect(line).toBeVisible();
    await page.mouse.up();
    await expect
      .poll(() =>
        rail
          .locator(':scope > [data-side-panel^="clock-"]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-side-panel"))),
      )
      .toEqual(["clock-0", "clock-2", "clock-1", "clock-3", "clock-4"]);
  } finally {
    await launched.close();
  }
});

/**
 * Outside request #2822, at any width: where the message box reaches into
 * the left rail's columns, a window under 1,192px wide at 100%
 * (docs/renderer.md, "Expanded panels beside the input"), the rail still
 * scrolls instead of folding, and ends above the message box and the last
 * turn's lane, so nothing it scrolls passes under them; Settings, which
 * takes the message box away, leaves it so. Data: the same five clock
 * fixtures and one turn with the first mate. Completion: no clock folded or
 * gathered; the rail lifted and scrolling, its room clear of the message
 * box and the lane, and its marks still for a second; ⇧F6 from the message
 * box bringing the lowest clock into that room; Settings leaving it scrolled
 * where it was, and, widened behind Settings, leaving no offset to take
 * later; the same after it;
 * and the same lift and clearance with every clock collapsed by hand in a
 * window too short for their headers.
 * Platform: hermetic hidden Electron with resizable content and the mock
 * provider. Shared resources: none beyond the default serial desktop lane.
 */
test("beside the message box the left rail scrolls above it instead of folding", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-beside-");
  seedClockPanels(userDataDir, cities);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page, app } = launched;
    await expect(page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {},
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    // As in the first journey, only this disposable window drops its minimum.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(app, page, { width: 1100, height: 500 });
    await askFirstmate(page, "What time is it in Sydney?");
    await expect(mateBubble(page)).toBeVisible();
    const rail = page.locator('[data-rail="left"]');
    const newYork = rail.locator('[data-side-panel="clock-4"]');
    // How often, over a second of frames, the rail's lift, overflow or
    // scroll mark changed: two rules undoing each other do so every few
    // frames, so any change in a window left alone is that loop.
    const marksChanged = () =>
      rail.evaluate(async (node) => {
        let changes = 0;
        const observer = new MutationObserver((records) => {
          changes += records.length;
        });
        observer.observe(node, {
          attributes: true,
          attributeFilter: ["data-rail-lifted", "data-rail-overflows", "data-rail-scrolls"],
        });
        for (let frame = 0; frame < 60; frame += 1)
          await new Promise<void>((done) => requestAnimationFrame(() => done()));
        observer.disconnect();
        return changes;
      });
    const expectScrollsAboveInput = async () => {
      await expect(rail).toHaveAttribute("data-rail-lifted", "");
      await expect(rail).toHaveAttribute("data-rail-scrolls", "");
      await expect(rail).not.toHaveAttribute("data-rail-headers-only", "");
      // Polled: a resize may lift once on its way, a loop never stops.
      await expect.poll(marksChanged).toBe(0);
      expect(Object.values(await drawnAs(page))).toEqual(cities.map(() => "drawn"));
      await expect(rail.locator("[data-side-panel-folded], [data-rail-more]")).toHaveCount(0);
      await expectClearOf(
        page,
        rail,
        page.locator("[data-prompt-dock]"),
        page.locator("[data-last-turn-slot]"),
      );
      expect(await inView(newYork)).toBe(false);
      await focusOn(promptInput(page));
      await pressWindowKey(app, "F6", ["shift"]);
      await expect
        .poll(() => newYork.evaluate((node) => node.contains(document.activeElement)))
        .toBe(true);
      await expect.poll(() => inView(newYork)).toBe(true);
      await rail.evaluate((node) => node.scrollTo({ top: 0 }));
    };
    await expectScrollsAboveInput();

    // Settings, which takes the message box and the rail's lift away, leaves
    // the rail scrolled to its end as it was.
    const end = await rail.evaluate((node) => {
      node.scrollTo({ top: node.scrollHeight });
      return node.scrollTop;
    });
    expect(end).toBeGreaterThan(0);
    await pressWindowKey(app, ",", ["meta"]);
    await expect(page.locator("[data-settings-column]")).toBeVisible();
    await leaveSettings(page);
    await expect(rail).toHaveAttribute("data-rail-lifted", "");
    await expect.poll(() => rail.evaluate((node) => node.scrollTop)).toBe(end);

    // Widened behind Settings until the message box clears the rail, it
    // comes back unlifted, as far down as that room allows, and keeps that
    // place when the window narrows again: Settings leaves no offset behind
    // to take later.
    await pressWindowKey(app, ",", ["meta"]);
    await expect(page.locator("[data-settings-column]")).toBeVisible();
    await resizeWindow(app, page, { width: 1400, height: 500 });
    await leaveSettings(page);
    await expect(rail).not.toHaveAttribute("data-rail-lifted", "");
    await expect.poll(marksChanged).toBe(0);
    const wide = await rail.evaluate((node) => node.scrollTop);
    expect(wide).toBeLessThan(end);
    await resizeWindow(app, page, { width: 1100, height: 500 });
    await expect(rail).toHaveAttribute("data-rail-lifted", "");
    await expect.poll(marksChanged).toBe(0);
    expect(await rail.evaluate((node) => node.scrollTop)).toBe(wide);
    await rail.evaluate((node) => node.scrollTo({ top: 0 }));
    await expectScrollsAboveInput();

    // Collapsed by hand, with no body to clear the message box for, its
    // headers alone need more than its whole height: it still ends above
    // the message box and scrolls to them.
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: Object.fromEntries(
          [0, 1, 2, 3, 4].map((index) => [`clock-${index}`, true]),
        ),
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    await resizeWindow(app, page, { width: 1100, height: 320 });
    await expect(rail).toHaveAttribute("data-rail-overflows", "");
    await expect(rail).toHaveAttribute("data-rail-lifted", "");
    await expect(rail).toHaveAttribute("data-rail-scrolls", "");
    await expect.poll(marksChanged).toBe(0);
    await expect(rail.locator("[data-side-panel-folded], [data-rail-more]")).toHaveCount(0);
    await expectClearOf(
      page,
      rail,
      page.locator("[data-prompt-dock]"),
      page.locator("[data-last-turn-slot]"),
    );
  } finally {
    await launched.close();
  }
});
