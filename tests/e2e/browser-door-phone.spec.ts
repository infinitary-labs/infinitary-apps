import { type Browser, chromium, expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { chromiumLaunchOptions } from "../helpers/browserChromiumTemp";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { cardBody, panelBody } from "./frames";
import { launchApp } from "./launch";
import { type Point, settled, within } from "./layout";
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { pairTab } from "./pairedBrowser";
import { readSavedData } from "./savedData";
import { shownCard, shownEntry } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * The phone layout in a real paired tab (docs/browser-door.md, "On a phone's
 * screen"), from the approved plan for opening the first mate in a browser,
 * part 4: at a phone's 393 x 852 the tab shows the iPhone app's screens. A
 * finger on a card's body, which the door's frame keeps from the page, turns
 * the card under the door's own policy; Tasks shows the captain's tasks, with
 * search as its only button; Settings says the first mate's computer is live, and its Models page
 * changes what that computer keeps, by touch and by key: the first mate's model, a level's model with its
 * reasoning and speed, the model tried first, Crew actions and the cost limit (docs/ios.md, "Models from
 * the phone"); and a choice pressed on
 * the phone is taken back by Undo beside the message box (outside issue #2904's approved plan), and
 * reaches the first mate's computer once left alone. A finger that starts on any
 * part of a long card moves its words, up to its last button (INF-24186's
 * approved plan, part "footer-follows-words"), and one that reads on steps the
 * page's bars aside until it turns back or the words end (the same plan's part
 * "bars-step-aside"). The layout itself is tests/browser/phone-layout.test.tsx's.
 */

const FIRST = "Choose the harbour for Friday";
const SECOND = "Read the tide table";
const THIRD = "Fuel the survey boat";
const TASK = "Paint the harbour wall";
const LONG = "Agree the harbour's winter rules";
const LONG_BODY = Array.from(
  { length: 12 },
  (_, n) =>
    `<p>Rule ${n + 1}. A boat over nine metres takes the outer wall from October to March, and its owner tells the harbour office the day before it leaves.</p>`,
).join("");
const STAYS = "Log the winter storms";
/** An invented Grok account, whose models offer reasoning and speed from the app's own catalog. */
const GROK = { provider: "xai", account: "acct_phone_grok" };
const NEXT_MODEL = "mock-next";
/** Long enough together, in the reply box's column, that the footer comes after the words. */
const LONG_CHOICES = ["Agree every rule", "Ask the boat owners", "Leave them for spring"];

/** Drags one finger over the page, as a phone sends it, and reads what `held` reads before it lifts. */
async function drag(
  tab: Page,
  from: Point,
  dx: number,
  dy: number,
  held?: () => Promise<void>,
): Promise<void> {
  const input = await tab.context().newCDPSession(tab);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", at?: Point) =>
    input.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
  await send("touchStart", from);
  for (let step = 1; step <= 8; step++)
    await send("touchMove", { x: from.x + (dx * step) / 8, y: from.y + (dy * step) / 8 });
  await held?.();
  await send("touchEnd");
  await input.detach();
}

/** Drags one finger sideways over the shown card's body. */
async function swipeBody(tab: Page, title: string, dx: number): Promise<void> {
  const box = await cardBody(tab, title).locator("p").first().boundingBox();
  if (!box) throw new Error(`${title} drew no body`);
  await drag(tab, { x: 196, y: box.y + box.height / 2 }, dx, 0);
}

const scrolled = (tab: Page) =>
  settled(tab, () =>
    shownEntry(tab)
      .locator("[data-card-body]")
      .evaluate((element) => element.scrollTop),
  );

/** Whether the whole of `part` stands inside the shown card, once the words are still. */
async function inSight(tab: Page, part: Locator): Promise<boolean> {
  await scrolled(tab);
  const [box, card] = [await part.boundingBox(), await cardEdges(tab)];
  return !!box && within(box, card).length === 0;
}

/** The shown card as it is drawn now: its scroller reaches past it, under the page's bars. */
const cardEdges = (tab: Page) =>
  shownEntry(tab)
    .locator("[data-card-plate]")
    .evaluate((plate) => {
      const box = plate.getBoundingClientRect();
      const drawn = window.getComputedStyle(plate, "::before");
      const y = box.y + plate.clientTop + Number.parseFloat(drawn.top);
      const end = box.bottom - plate.clientTop - Number.parseFloat(drawn.bottom);
      return { x: box.x, y, width: box.width, height: end - y };
    });

/** Where the top bar's Settings ends, the message box starts and the last words of `title` stand, once nothing moves. */
const barsAndWords = (tab: Page, title: string) =>
  settled(tab, async () => {
    const top = await tab.locator("button[data-phone-settings]").boundingBox();
    const foot = await tab.locator("[data-prompt-dock]").boundingBox();
    const words = await cardBody(tab, title).getByText("Rule 12.").boundingBox();
    if (!top || !foot || !words) throw new Error("The page drew no bars or words");
    return { top: top.y + top.height, foot: foot.y, words: words.y };
  });

/** Where the words stand once one finger has dragged up or down from the middle of `part`, against where they stood. */
async function draggedFrom(tab: Page, part: Locator, dy: number): Promise<"up" | "down" | "still"> {
  const before = await scrolled(tab);
  const box = await part.boundingBox();
  if (!box) throw new Error("The shown card drew no such part");
  await drag(tab, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 0, dy);
  const after = await scrolled(tab);
  return after === before ? "still" : after > before ? "up" : "down";
}

test("a paired phone shows the iPhone app's screens, and a finger on a card's body turns it", async () => {
  const userDataDir = scratchDir("infinitary-browser-phone-");
  const db = openDatabase(userDataDir);
  const cards = new CardStore(db);
  for (const [index, title] of [FIRST, SECOND, THIRD].entries())
    cards.upsert({
      id: `harbour-${index + 1}`,
      title,
      author: "firstmate",
      meta: "firstmate",
      priority: 50 - index,
      body: "<p>The east harbour has room on Friday; the west one is full until Sunday.</p>",
      status: "ready",
      createdAt: Date.now(),
      actions: [{ id: "east", label: "Take the east harbour", default: true }],
    });
  seedTask(new TaskService({ db, strict: true }), {
    id: "harbour-wall",
    title: TASK,
    status: "queued",
    startPolicy: "on-request",
  });
  db.close();
  seedAccountStore(userDataDir, GROK.provider, GROK.account);
  seedAccountAuth(userDataDir, GROK.provider, GROK.account, {
    [GROK.provider]: { type: "api_key", key: "disposable-key" },
  });
  seedAccountRegistry(userDataDir, [
    {
      id: GROK.account,
      providerId: GROK.provider,
      kind: "api_key",
      label: "Personal",
      enabled: true,
      createdAt: 1,
    },
  ]);
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    modelsJson: (port) => {
      const config = JSON.parse(mockModelsJson(port));
      config.providers[MOCK_PROVIDER_ID].models.push({ id: NEXT_MODEL, name: "Next mock model" });
      return JSON.stringify(config);
    },
    env: { INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()) },
  });
  let browser: Browser | undefined;
  try {
    // The seeded account is for Settings, never the first mate's answering session.
    await launched.page.evaluate((model) => window.infinitary.settings.setFirstmateModel(model), {
      provider: MOCK_PROVIDER_ID,
      id: MOCK_MODEL_ID,
    });
    browser = await chromium.launch(chromiumLaunchOptions({}));
    const tab = await browser.newPage({
      viewport: { width: 393, height: 852 },
      hasTouch: true,
      isMobile: true,
    });
    // What the tab asks for, in order, and what the door says of the Tasks panel's own modules: the
    // web page's report, that it "took a long time to load on my phone".
    const asked: string[] = [];
    tab.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        const said = /^\{"t":"invoke","id":\d+,"channel":"([^"]+)"/.exec(String(payload));
        if (said?.[1]) asked.push(said[1]);
      }),
    );
    const modules: { keeps: string | undefined; packed: string | undefined }[] = [];
    tab.on("response", (answer) => {
      if (/\/frame\/[^/]+\/lib\//.test(answer.url()))
        modules.push({
          keeps: answer.headers()["cache-control"],
          packed: answer.headers()["content-encoding"],
        });
    });
    await pairTab(launched.app, launched.page, tab);
    await expect(shownCard(tab, FIRST)).toBeVisible();
    await expect
      .poll(() => asked.filter((channel) => channel === "inf:tasks:board"))
      .toHaveLength(1);
    expect(asked.indexOf("inf:cards:list")).toBeGreaterThanOrEqual(0);
    expect(asked.indexOf("inf:cards:list")).toBeLessThan(asked.indexOf("inf:tasks:board"));
    await expect(tab.locator("[data-rail]")).toHaveCount(0);

    await swipeBody(tab, FIRST, -170);
    await expect(shownCard(tab, SECOND)).toBeVisible();
    await swipeBody(tab, SECOND, 170);
    await expect(shownCard(tab, FIRST)).toBeVisible();

    await tab.getByRole("tab", { name: m.phoneTabTasks(), exact: true }).tap();
    const board = tab.locator('[data-side-panel="now"]');
    const tasks = panelBody(tab, "now");
    // e2e-frame-actions: native -- the tab is a real browser with a touch screen, and a finger reaching the panel is what this checks.
    await tasks.getByRole("button", { name: /^backlog/i }).tap();
    // The panel's own box can clip its frame to nothing, which only the viewport's reading sees.
    await expect(tasks.getByText(TASK, { exact: true })).toBeInViewport({ ratio: 1 });
    expect(asked.filter((channel) => channel === "inf:tasks:board")).toHaveLength(1);
    expect(modules.length).toBeGreaterThan(0);
    for (const each of modules)
      expect(each).toEqual({ keeps: "max-age=31536000, immutable", packed: "br" });
    await expect(board.locator("header").getByRole("button")).toHaveCount(1);
    await tab.getByRole("button", { name: m.phoneCommonSettings(), exact: true }).tap();
    // The sheet is named after the page it shows, so what it holds says it is Settings.
    const settings = tab.getByRole("dialog").filter({ has: tab.locator("[data-phone-settings]") });
    await expect(settings.locator("[data-phone-open=computer]")).toContainText(m.phoneReachLive());

    // Models is the page both apps draw, changed here by touch and by key, and read back on the computer.
    const saved = () =>
      launched.page.evaluate(async () => ({
        crew: (await window.infinitary.settings.getCrewActions()).pick,
        cost: (await window.infinitary.settings.getCostLimit()).limit,
      }));
    await settings.locator("[data-phone-open=intelligence]").tap();
    await settings.locator("[data-phone-open=models]").tap();
    const row = (id: string) => settings.locator(`[data-phone-row="${id}"]`);
    const back = settings.locator("[data-phone-back]");

    await row("firstmate").tap();
    const nextMate = { provider: MOCK_PROVIDER_ID, id: NEXT_MODEL };
    await pressKey(
      row("firstmate-model").locator(`input[value="${MOCK_PROVIDER_ID}/${NEXT_MODEL}"]`),
      "Space",
    );
    await expect
      .poll(() => launched.page.evaluate(() => window.infinitary.settings.getFirstmateModel()))
      .toEqual(nextMate);
    await back.tap();

    const grok = await launched.page.evaluate(async (provider) => {
      const { models } = await window.infinitary.models.slots();
      return models.find(
        (one) =>
          one.provider === provider &&
          !one.slots.includes("low") &&
          one.reasoningCapabilities?.levels.includes("low"),
      )?.id;
    }, GROK.provider);
    if (!grok) throw new Error("The Grok account has no model to add to a level");
    const key = `${GROK.provider}/${grok}`;
    /** What the computer keeps of the chosen model. */
    const kept = () =>
      launched.page.evaluate(
        async ({ provider, id }) => {
          const { models } = await window.infinitary.models.slots();
          const model = models.find((one) => one.provider === provider && one.id === id);
          const { pins } = await window.infinitary.settings.getRouting();
          return {
            low: model?.slots.includes("low"),
            reasoning: model?.reasoning?.low?.chosen,
            speed: model?.speed ?? "standard",
            first: pins.some((pin) => pin.id === id),
          };
        },
        { provider: GROK.provider, id: grok },
      );
    const plain = { low: false, reasoning: undefined, speed: "standard", first: false };
    expect(await kept()).toEqual(plain);
    await row("level:low").tap();
    await pressKey(row("add:low"), "Enter");
    await row(`take:${key}`).tap();
    await expect.poll(kept).toEqual({ ...plain, low: true });
    await pressKey(row(`model:${key}`), "Enter");
    await row(`reasoning:low:${key}`).tap();
    await pressKey(row("pick").locator("input[value=low]"), "Space");
    await expect.poll(kept).toEqual({ ...plain, low: true, reasoning: "low" });
    await pressKey(back, "Enter");
    await row("speed").locator("label:has(input[value=fast])").tap();
    await expect.poll(kept).toEqual({ ...plain, low: true, reasoning: "low", speed: "fast" });
    const first = row("always").getByRole("switch");
    await pressKey(first, "Space");
    await expect.poll(kept).toEqual({ low: true, reasoning: "low", speed: "fast", first: true });
    await expect(first).toBeChecked();
    await back.tap();
    await back.tap();

    // A question takes its button's place and the keys with it: to No, and back to the button.
    await pressKey(row("reset"), "Enter");
    await expect(row("reset")).toHaveCount(0);
    const no = settings.locator("[data-phone-answer=no]");
    await expect(no).toBeFocused();
    await pressKey(no, "Enter");
    await expect(row("reset")).toBeFocused();
    expect((await kept()).low).toBe(true);

    await settings.locator("[data-phone-row=crew-actions] label:has(input[value=ask])").tap();
    await expect.poll(async () => (await saved()).crew).toBe("ask");
    const limit = settings.locator("[data-phone-row=cost-limit]").getByRole("switch");
    await pressKey(limit, "Space");
    await expect.poll(async () => (await saved()).cost).toEqual({ none: true });
    await pressKey(limit, "Space");
    await expect(limit).toBeChecked();
    const amount = settings.locator("[data-phone-row=cost-amount] input");
    await amount.fill("12.5");
    await pressKey(amount, "Enter");
    await expect.poll(async () => (await saved()).cost).toEqual({ usd: 12.5 });
    await settings.getByRole("button", { name: m.phoneCommonDone(), exact: true }).tap();

    await tab.getByRole("tab", { name: m.phoneTabHome(), exact: true }).tap();
    const east = shownEntry(tab).getByRole("button", {
      name: "Take the east harbour",
      exact: true,
    });
    await east.tap();
    // The first card not read yet comes up (design skill CardStack), and the second one was.
    await expect(shownCard(tab, THIRD)).toBeVisible();
    const undo = tab.locator("[data-phone-undo] [data-card-undo]");
    await expect(undo).toBeVisible();
    // The arrows stay beside Undo (card-undo.spec.ts, the maintainer's ruling).
    await tab.locator("[data-phone-undo] [data-phone-page=next]").tap();
    await expect(shownCard(tab, SECOND)).toBeVisible();
    await undo.tap();
    await expect(shownCard(tab, FIRST)).toBeVisible();
    await expect(tab.locator("[data-phone-undo]")).toHaveCount(0);
    await east.tap();
    await expect(shownCard(tab, SECOND)).toBeVisible();
    await expect
      .poll(() =>
        readSavedData(userDataDir, (saved) =>
          saved.prepare("SELECT chosen_action FROM cards WHERE id = ?").get("harbour-1"),
        ),
      )
      .toEqual({ chosen_action: "east" });
  } finally {
    await browser?.close();
    await launched.close();
  }
});

test("a finger that starts anywhere on a long card moves its words, down to its last button", async () => {
  const userDataDir = scratchDir("infinitary-browser-phone-long-");
  const db = openDatabase(userDataDir);
  const cards = new CardStore(db);
  cards.upsert({
    id: "harbour-rules",
    title: LONG,
    author: "firstmate",
    meta: "firstmate",
    priority: 50,
    body: LONG_BODY,
    status: "ready",
    createdAt: Date.now(),
    actions: LONG_CHOICES.map((label, index) => ({
      id: `choice-${index}`,
      label,
      ...(index === 0 ? { default: true as const } : {}),
    })),
  });
  cards.upsert({
    id: "harbour-tides",
    title: SECOND,
    author: "firstmate",
    meta: "firstmate",
    priority: 40,
    body: "<p>High water is at nine.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [],
  });
  cards.upsert({
    id: "harbour-storms",
    title: STAYS,
    author: "firstmate",
    meta: "firstmate",
    priority: 30,
    body: LONG_BODY,
    status: "ready",
    createdAt: Date.now(),
    actions: [{ id: "log", label: "Log them", default: true }],
  });
  db.close();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()) },
  });
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch(chromiumLaunchOptions({}));
    const tab = await browser.newPage({
      viewport: { width: 402, height: 620 },
      hasTouch: true,
      isMobile: true,
    });
    await pairTab(launched.app, launched.page, tab);
    await expect(shownCard(tab, LONG)).toBeVisible();
    await expect(cardBody(tab, LONG).getByText("Rule 12.")).toBeAttached();

    const card = shownEntry(tab);
    expect(await draggedFrom(tab, card.locator("[data-card-head]"), -80)).toBe("up");
    const last = card.getByRole("button", { name: LONG_CHOICES[2], exact: true });
    const words = { x: 201, y: 300 };
    const readOn = async () => {
      for (let turn = 0; turn < 20 && !(await inSight(tab, last)); turn++)
        await drag(tab, words, 0, -200);
    };
    await readOn();
    expect(await inSight(tab, last)).toBe(true);

    for (const part of [card.getByRole("textbox"), last]) {
      expect(await draggedFrom(tab, part, 120)).toBe("down");
      await readOn();
    }
    // No drag was a press: the card still waits for a choice, and a sideways one turns it.
    await expect(shownCard(tab, LONG)).toBeVisible();
    await drag(tab, words, -180, 0);
    await expect(shownCard(tab, SECOND)).toBeVisible();

    // Reading on steps both bars aside, and a finger that turns back brings them in.
    await tab.setViewportSize({ width: 393, height: 852 });
    await swipeBody(tab, SECOND, -180);
    await expect(shownCard(tab, STAYS)).toBeVisible();
    await expect(cardBody(tab, STAYS).getByText("Rule 12.")).toBeAttached();
    const shown = await barsAndWords(tab, STAYS);
    await drag(tab, words, 0, -120);
    const away = await barsAndWords(tab, STAYS);
    expect(away.top).toBeLessThanOrEqual(0);
    expect(away.foot).toBeGreaterThanOrEqual(852);
    await drag(tab, words, 0, 60);
    expect(await barsAndWords(tab, STAYS)).toMatchObject({ top: shown.top, foot: shown.foot });

    // Near the end the bottom bar rides in under the finger, and the top bar comes as it lifts, with the words still.
    await drag(tab, words, 0, -120);
    // A finger's scroll coasts on past its lift, and would carry the words on from where they are put.
    await scrolled(tab);
    const scroller = card.locator("[data-card-body]");
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight - 230;
    });
    expect((await barsAndWords(tab, STAYS)).foot).toBeGreaterThanOrEqual(852);
    let held = away;
    await drag(tab, { x: 201, y: 500 }, 0, -200, async () => {
      held = await barsAndWords(tab, STAYS);
    });
    expect(held.top).toBeLessThanOrEqual(0);
    expect(held.foot).toBeGreaterThan(shown.foot);
    expect(held.foot).toBeLessThan(852);
    expect(await barsAndWords(tab, STAYS)).toEqual({ ...shown, words: held.words });
  } finally {
    await browser?.close();
    await launched.close();
  }
});
