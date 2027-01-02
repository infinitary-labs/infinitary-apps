import { type Browser, chromium, expect, type Locator, type Page, test } from "@playwright/test";
import { CARD_CHAT_LABEL } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody, panelBody } from "./frames";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { type Point, settled, within } from "./layout";
import type { Scenario } from "./mockProvider";
import { pairTab } from "./pairedBrowser";
import { answering } from "./providerRequest";
import { nowFrame, pressRow, recordFrame, showRecordTab } from "./rails";
import { readSavedData } from "./savedData";
import { cardReply, showCard, shownCard, shownEntry } from "./stack";

/**
 * The phone layout in a real paired tab (docs/browser-door.md, "On a phone's
 * screen"), from the approved plan for opening the first mate in a browser,
 * part 4: at a phone's 393 x 852 the tab shows the iPhone app's screens. A
 * finger on a card's body, which the door's frame keeps from the page, turns
 * the card under the door's own policy; Tasks shows the captain's tasks, with
 * search as its only button; Settings says the first mate's computer is live; and a choice pressed on
 * the phone is taken back by Undo beside the message box (outside issue #2904's approved plan), and
 * reaches the first mate's computer once left alone. A finger that starts on any
 * part of a long card moves its words, up to its last button (INF-24186's
 * approved plan, part "footer-follows-words"), and one that reads on steps the
 * page's bars aside until it turns back or the words end (the same plan's part
 * "bars-step-aside"). A card's replies are on its back: the line over the reply
 * box, Chat and Card turn it, and a reply from the first mate's computer never
 * does (the same plan's part "replies-on-the-back"). The layout itself is tests/browser/phone-layout.test.tsx's.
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
const QUAY_ANSWER = "The east one.";
/** The first mate's own card, whose replies it answers as the tab looks on. */
const BERTH = {
  id: "card-fm-berth",
  title: "Keep the outer berth",
  revised: "Keep the inner berth",
};
const ASKS = { why: "Why the outer one?", change: "Take the inner one instead" };
const SAYS = { why: "It is the deeper of the two.", change: "The card now keeps the inner berth." };
const STAYS = "Log the winter storms";
/** Long enough together, in the reply box's column, that the footer comes after the words. */
const LONG_CHOICES = ["Agree every rule", "Ask the boat owners", "Leave them for spring"];

/** Answers a question under the berth's card in words, and a change by revising that card. */
const berthAnswers: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    if (!latestUserTail.includes(`about: card ${BERTH.id}`)) return undefined;
    if (latestUserTail.includes(ASKS.change))
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              id: BERTH.id,
              title: BERTH.revised,
              body: "<p>The inner berth is free from Monday.</p>",
              actions: [
                { id: "keep", label: "Keep it", default: true },
                { id: "outer", label: "Back to the outer one" },
              ],
              reply: SAYS.change,
              ...answering(latestUserTail),
            },
          },
        ],
      };
    return latestUserTail.includes(ASKS.why) ? { text: SAYS.why } : undefined;
  };

/**
 * How long a finger rests before it lifts, ms. The moves reach the page in
 * uneven bursts, from which Chromium can misread the speed at the lift and
 * throw the words back where they came from; a finger at rest throws nothing.
 */
const REST_MS = 120;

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
  await tab.waitForTimeout(REST_MS);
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
      .locator("[data-card-body]:not([inert] *)")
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
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()) },
  });
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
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
    const settings = tab.getByRole("dialog", { name: m.phoneCommonSettings(), exact: true });
    await expect(settings.locator("[data-phone-open=computer]")).toContainText(m.phoneReachLive());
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
    browser = await chromium.launch();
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
    // A scroll still on its way would carry the words on from where they are put.
    await scrolled(tab);
    const scroller = card.locator("[data-card-body]:not([inert] *)");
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

/** Every control and field of the page a screen reader is told of, as Chromium's accessibility tree holds them. */
async function spoken(tab: Page, role: string, name: string): Promise<number> {
  const reader = await tab.context().newCDPSession(tab);
  const { nodes } = await reader.send("Accessibility.getFullAXTree");
  await reader.detach();
  return nodes.filter(
    (node) => !node.ignored && node.role?.value === role && node.name?.value === name,
  ).length;
}

test("a card's replies are on its back, and only the person's own tap or reply turns it", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-browser-phone-back-");
  const db = openDatabase(userDataDir);
  const cards = new CardStore(db);
  const tasks = new TaskService({ db, strict: true });
  cards.upsert({
    id: "harbour-rules",
    title: LONG,
    author: "firstmate",
    meta: "firstmate",
    priority: 10,
    body: LONG_BODY,
    status: "ready",
    createdAt: Date.now(),
    actions: [{ id: "agree", label: "Agree every rule", default: true }],
  });
  for (let line = 1; line <= 16; line++)
    cards.appendMessage({
      cardId: "harbour-rules",
      who: line % 2 ? "captain" : "firstmate",
      text: `Note ${line}. The outer wall takes the long boats, and the harbour office hears of each the day before it leaves.`,
    });
  cards.upsert({
    id: BERTH.id,
    title: BERTH.title,
    author: "firstmate",
    meta: "firstmate",
    priority: 8,
    body: "<p>The outer berth is free from Monday.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [{ id: "keep", label: "Keep it", default: true }],
  });
  const answered = seedTask(tasks, { id: "harbour-lamps", title: TASK, status: "completed" });
  cards.upsert({
    id: "harbour-lamps-card",
    taskId: answered.id,
    title: THIRD,
    author: "firstmate",
    meta: "firstmate",
    priority: 5,
    body: "<p>The boat takes fuel at the east quay.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [],
  });
  cards.appendMessage({ cardId: "harbour-lamps-card", who: "captain", text: "Which quay?" });
  cards.appendMessage({ cardId: "harbour-lamps-card", who: "firstmate", text: QUAY_ANSWER });
  cards.resolve("harbour-lamps-card", "close");
  tasks.close(answered.id, {
    status: "done",
    reason: "answered",
    actor: "captain",
    text: "answered",
  });
  db.close();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [berthAnswers],
    env: { INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()) },
  });
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const tab = await browser.newPage({
      viewport: { width: 393, height: 852 },
      hasTouch: true,
      isMobile: true,
    });
    await pairTab(launched.app, launched.page, tab);
    const card = shownEntry(tab);
    const line = card.locator("[data-thread-cue-turns]");
    const back = card.locator("[data-card-back]");
    const face = card.locator("[data-response-card]");
    const turnBack = back.locator("[data-card-turn-back]");
    const said = back.locator("[data-thread-message]");
    const onBack = async () => {
      await expect(face).toHaveAttribute("inert", "");
      await expect(back).toBeVisible();
      await expect(back).not.toHaveAttribute("inert", "");
    };
    const onFace = async () => {
      await expect(back).toHaveCount(0);
      await expect(face).not.toHaveAttribute("inert", "");
    };

    // The line says who wrote last and how many there are; a tap shows the thread, and Card the words.
    await expect(shownCard(tab, LONG)).toBeVisible();
    await expect(line).toContainText("Note 16.");
    await expect(line).toContainText(m.cardThreadMessageCount({ count: 16 }));
    await line.tap();
    await onBack();
    await expect(said).toHaveCount(16);
    await expect(said.last()).toBeInViewport();
    // Only the side that shows is there for a screen reader: one reply box and one of each button.
    expect(await spoken(tab, "textbox", m.cardThreadReplyField())).toBe(1);
    expect(await spoken(tab, "button", "Agree every rule")).toBe(1);

    // A finger reads the thread on: the bars step aside, and the reply box stays in sight.
    const top = () => tab.locator("button[data-phone-settings]").boundingBox();
    const scroller = card.locator("[data-card-body]:not([inert] *)");
    for (let turn = 0; turn < 12 && (await scrolled(tab)) > 0; turn++)
      await drag(tab, { x: 196, y: 300 }, 0, 260);
    expect(await scrolled(tab)).toBe(0);
    await drag(tab, { x: 196, y: 420 }, 0, -130);
    await scrolled(tab);
    const settings = await settled(tab, top);
    expect((settings?.y ?? 0) + (settings?.height ?? 0)).toBeLessThanOrEqual(0);
    expect(await inSight(tab, back.getByRole("textbox"))).toBe(true);
    await drag(tab, { x: 196, y: 300 }, 0, 60);
    await scrolled(tab);
    expect((await settled(tab, top))?.y).toBeGreaterThanOrEqual(0);

    // One draft serves both sides, and each keeps its place.
    await back.getByRole("textbox").fill("Half a thought");
    const readTo = await scrolled(tab);
    await turnBack.tap();
    await onFace();
    await expect(face.getByRole("textbox")).toHaveValue("Half a thought");
    await expect(cardBody(tab, LONG).getByText("Rule 1.")).toBeVisible();
    await face.getByRole("textbox").fill("");
    await line.tap();
    await onBack();
    expect(await scrolled(tab)).toBe(readTo);
    expect(await scroller.evaluate((element) => element.hasAttribute("data-card-whole"))).toBe(
      true,
    );
    await turnBack.tap();
    await onFace();

    // The thread's key turns it over and back.
    await tab.keyboard.press("ControlOrMeta+Backslash");
    await onBack();
    await tab.keyboard.press("ControlOrMeta+Backslash");
    await onFace();

    // A reply sent from the face turns the card to show it, and the first mate has it.
    await tab.locator("[data-phone-page=next]").first().tap();
    await expect(shownCard(tab, BERTH.title)).toBeVisible();
    await leaveSettings(launched.page);
    await showCard(launched.page, BERTH.title);
    await expect(line).toHaveCount(0);
    await face.getByRole("textbox").fill(ASKS.why);
    await face.getByRole("button", { name: CARD_CHAT_LABEL, exact: true }).tap();
    await onBack();
    await expect(back.getByText(ASKS.why)).toBeInViewport();
    await expect(back.getByText(SAYS.why)).toBeVisible({ timeout: 30_000 });
    const kept = () =>
      launched.page.evaluate(async (id) => {
        const { messages } = await window.infinitary.cards.thread(id);
        return messages.map(({ who, text }) => `${who}: ${text}`);
      }, BERTH.id);
    expect(await kept()).toEqual([`captain: ${ASKS.why}`, `firstmate: ${SAYS.why}`]);

    // The first mate's next answer lands while the face shows: the line marks it, and the card stays.
    await turnBack.tap();
    await onFace();
    const home = cardReply(launched.page);
    await home.field.fill(ASKS.why);
    await home.send.click();
    await expect.poll(async () => (await kept()).length, { timeout: 30_000 }).toBe(4);
    await expect(line).toContainText(m.cardThreadNewCount({ count: "1" }));
    await onFace();

    // A revision that lands while the back shows marks Card, and the back stays.
    await line.tap();
    await onBack();
    await expect(turnBack).not.toContainText(m.cardThreadCardUpdated());
    await home.field.fill(ASKS.change);
    await home.send.click();
    await expect(back.getByText(SAYS.change)).toBeVisible({ timeout: 30_000 });
    await expect(turnBack).toContainText(m.cardThreadCardUpdated());
    await onBack();
    await turnBack.tap();
    await onFace();
    await expect(shownCard(tab, BERTH.revised)).toBeVisible();
    await expect(line).toContainText(SAYS.change);

    // An answered card, opened from its task's record, has the same line and back, with no reply box.
    await tab.getByRole("tab", { name: m.phoneTabTasks(), exact: true }).tap();
    await nowFrame(tab)
      .locator('[data-now-group-header="landed"]')
      .evaluate((el) => (el as HTMLElement).click());
    await pressRow(tab, answered.key);
    await showRecordTab(tab, "cards");
    await recordFrame(tab)
      .locator("[data-record-card] button")
      .first()
      .evaluate((el) => (el as HTMLElement).click());
    await expect(tab.locator('[data-past-card="harbour-lamps-card"]')).toBeVisible();
    await expect(line).toContainText(QUAY_ANSWER);
    await line.tap();
    await expect(back).toBeVisible();
    await expect(said).toHaveCount(2);
    await expect(back.getByRole("textbox")).toHaveCount(0);
    await turnBack.tap();
    await expect(back).toHaveCount(0);
    await expect(tab.locator('[data-past-card="harbour-lamps-card"]')).toBeVisible();
  } finally {
    await browser?.close();
    await launched.close();
  }
});
