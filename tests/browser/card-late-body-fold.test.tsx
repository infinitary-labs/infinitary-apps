import type { CardThread } from "@shared/cards";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { bodyDrawn, inCardBody, inShown, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * INF-16716: a card's body mounts once its thread is read, and one that came
 * after the stage had begun watching the card was never watched. Opening a
 * fold in it, such as someone else's own story on a merge card, left the card
 * at its closed height with the fold in a scroller a few lines tall (the
 * journey tests/e2e/their-own-story.spec.ts, on hosted Linux).
 */

const TITLE = "Merge the reviewed contribution";
const STORY = [
  "The footer's last word dropped to a line of its own on narrow windows.",
  "The footer now keeps its last two words together at every width.",
  "I opened the page at 360, 768 and 1440 pixels and read the footer at each.",
  "Pages in languages with long words can still wrap earlier than before.",
];
const BODY = `<p>I read the contributor's change and its checks at this version.</p><details><summary>Their own story</summary>${STORY.map((line) => `<p>${line}</p>`).join("")}</details>`;

test("a card whose body came late grows around a fold opened in it", async () => {
  const home = await seededHome({ title: TITLE, body: BODY });
  const bridge = fakeBridge(home);
  let answerThread = () => {};
  const read = new Promise<void>((resolve) => {
    answerThread = resolve;
  });
  bridge.answer("inf:cards:thread", async (cardId) => {
    await read;
    return { cardId, messages: [] } satisfies CardThread;
  });
  bridge.answer("inf:cards:seen-update", { ok: true });
  await page.viewport(1280, 1000);
  await openWindow(bridge);
  await expect.poll(() => bridge.requests("inf:cards:thread").length).toBeGreaterThan(0);
  await expect
    .poll(() => document.querySelector('[data-stage-entry="shown"] [data-card-body] [aria-busy]'))
    .not.toBeNull();
  await stageAtRest();

  answerThread();
  await bodyDrawn(TITLE);
  await stageAtRest();
  const card = inShown("[data-response-card]");
  const scroller = inShown("[data-card-body]");
  const closed = card.getBoundingClientRect().height;
  expect(scroller.scrollHeight - scroller.clientHeight).toBe(0);

  const story = await inCardBody(TITLE, () => {
    const fold = document.querySelector("details");
    if (!fold) throw new Error("The card drew no fold");
    const before = fold.getBoundingClientRect().height;
    fold.open = true;
    return fold.getBoundingClientRect().height - before;
  });
  expect(story).toBeGreaterThan(100);
  await expect
    .poll(() => card.getBoundingClientRect().height, { message: "the card grows" })
    .toBeGreaterThan(closed);
  await expect
    .poll(() => scroller.scrollHeight - scroller.clientHeight, { message: "the fold is whole" })
    .toBe(0);
});
