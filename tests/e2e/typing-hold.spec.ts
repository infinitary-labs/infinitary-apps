import { expect, type Page, test } from "@playwright/test";
import { TYPING_PAUSE_MS } from "../../src/shared/typingPause";
import { waitForFirstmateIdle } from "./crew";
import { type LaunchedApp, launchApp } from "./launch";
import { promptInput } from "./prompt";
import { HELD_CARDS, typingHeld } from "./scenarios/typingHeld";
import { cardReply, expectCardSeen, pager, pushCards, shownCard, shownEntry } from "./stack";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * Issue #1801: while the person types anywhere in the window, the main
 * message box included, no new card comes to the front until they send or
 * stop typing (docs/typing-hold.md).
 */

type HeldCard = (typeof HELD_CARDS)[keyof typeof HELD_CARDS];

/** Real typing speed, so words keep going in while a card arrives. */
const KEY_DELAY_MS = 60;

/** The id the card store gave the open card with this title, if one is open. */
const openCardId = (page: Page, title: string) =>
  page.evaluate(
    async (wanted) =>
      (await window.infinitary.cards.list()).find((card) => card.title === wanted)?.id,
    title,
  );

/** Asks for a card from the main box; the first mate raises it only once released. */
async function askHeld(launched: LaunchedApp, card: HeldCard): Promise<void> {
  const provider = launched.mockProvider;
  if (!provider) throw new Error("Holding a card needs the mock provider");
  await waitForFirstmateIdle(launched.page);
  const held = provider.heldThreadAnswers();
  const input = promptInput(launched.page);
  await focusOn(input);
  await input.fill(card.ask);
  await pressKey(input, "Enter");
  await expect.poll(() => provider.heldThreadAnswers()).toBe(held + 1);
}

/** Lets the oldest held card go, returning once the card store holds it. */
async function release(launched: LaunchedApp, card: HeldCard): Promise<void> {
  launched.mockProvider?.releaseThreadAnswer(1);
  await expect.poll(() => openCardId(launched.page, card.title)).toBeDefined();
}

test("a card that would take the stage waits while the person types", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ scenarios: [typingHeld], withMockProvider: true });
  try {
    const { app, page } = launched;
    const input = promptInput(page);
    await waitForFirstmateIdle(page);
    await expect(shownEntry(page)).toHaveCount(0);

    await test.step("typing in the message box holds the card until the message is sent", async () => {
      await askHeld(launched, HELD_CARDS.tide);
      await focusOn(input);
      await typeInto(input, "Remind the crew to check the ", { delay: KEY_DELAY_MS });
      await release(launched, HELD_CARDS.tide);
      await typeInto(input, "mooring lines before dark", { delay: KEY_DELAY_MS });
      await expect(shownEntry(page)).toHaveCount(0);
      await pressKey(input, "Enter");
      await expect(shownCard(page, HELD_CARDS.tide.title)).toBeVisible();
    });

    await test.step("words left in the box hold the card until typing pauses", async () => {
      await pressKey(page.getByRole("button", { name: "Answer now", exact: true }), "Enter");
      await expect(shownEntry(page)).toHaveCount(0);
      await askHeld(launched, HELD_CARDS.berth);
      await focusOn(input);
      await typeInto(input, "Then ask the harbour ", { delay: KEY_DELAY_MS });
      await release(launched, HELD_CARDS.berth);
      await typeInto(input, "master", { delay: KEY_DELAY_MS });
      const stopped = Date.now();
      await expect(shownEntry(page)).toHaveCount(0);
      await expect(shownCard(page, HELD_CARDS.berth.title)).toBeVisible({
        timeout: TYPING_PAUSE_MS * 2,
      });
      expect(Date.now() - stopped).toBeGreaterThanOrEqual(TYPING_PAUSE_MS - 1_000);
      await expect(input).toHaveValue("Then ask the harbour master");
    });

    // docs/card-authoring.md, "Declared continuity": a declared card arriving
    // while the person types in the shown card waits as new, one page away.
    await test.step("typing in the shown card's reply lets a card declared to take the stage wait as new, one page away", async () => {
      // Words left in the main box keep the first mate listening.
      await input.fill("");
      await askHeld(launched, HELD_CARDS.pilot);
      const reply = cardReply(page).field;
      await focusOn(reply);
      await typeInto(reply, "North dock", { delay: KEY_DELAY_MS });
      await release(launched, HELD_CARDS.pilot);
      await expect(pager(page, 2)).toBeVisible();
      await typeInto(reply, " by the crane", { delay: KEY_DELAY_MS });
      await expect(shownCard(page, HELD_CARDS.berth.title)).toBeVisible();
      await reply.fill("");
      await expect(pager(page, 2)).toBeVisible();
      await expect(shownCard(page, HELD_CARDS.berth.title)).toBeVisible();
    });

    await test.step("typing in the message box holds a card declared to take the stage behind the shown card, which comes to the front once the message is sent", async () => {
      await askHeld(launched, HELD_CARDS.lock);
      await focusOn(input);
      await typeInto(input, "Tell the pilot ", { delay: KEY_DELAY_MS });
      await release(launched, HELD_CARDS.lock);
      await typeInto(input, "half past five", { delay: KEY_DELAY_MS });
      await expect(shownCard(page, HELD_CARDS.berth.title)).toBeVisible();
      await expect(pager(page, 2)).toBeVisible();
      await pressKey(input, "Enter");
      await expect(shownCard(page, HELD_CARDS.lock.title)).toBeVisible();
      await expect(pager(page, 3)).toBeVisible();
    });

    await test.step("cards the person brings back with Put every card aside or bring them back come at once while they type", async () => {
      await focusOn(input);
      await typeInto(input, "Ask who keeps ", { delay: KEY_DELAY_MS });
      await pressWindowKey(app, "m", ["meta", "alt", "shift"]);
      await expect(shownEntry(page)).toHaveCount(0);
      await typeInto(input, "the night watch", { delay: KEY_DELAY_MS });
      const asked = Date.now();
      await pressWindowKey(app, "m", ["meta", "alt", "shift"]);
      await expect(pager(page, 3)).toBeVisible();
      expect(Date.now() - asked).toBeLessThan(TYPING_PAUSE_MS / 2);
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("Ask who keeps the night watch");
    });
  } finally {
    await launched.close();
  }
});

// The maintainers' review of this hold's pull request: the window gets card
// changes grouped into one push (`cardBroadcast.ts`), so one push can take
// the shown card away and bring a new one. The journey lands that push at a
// moment it holds, from the open cards themselves (`pushCards`).
test("a card arriving in the push that takes the shown card away waits while the person types", async () => {
  test.setTimeout(120_000);
  const launched = await launchApp({ scenarios: [typingHeld], withMockProvider: true });
  try {
    const { app, page } = launched;
    const input = promptInput(page);
    await waitForFirstmateIdle(page);
    for (const card of [HELD_CARDS.tide, HELD_CARDS.berth]) {
      await askHeld(launched, card);
      await release(launched, card);
    }
    await expect(pager(page, 2)).toBeVisible();
    await expect(shownCard(page, HELD_CARDS.tide.title)).toBeVisible();
    // Both settle first: a later push of the open cards, such as the one
    // recording the shown card's reading, would land over the pushes below.
    await expectCardSeen(page, HELD_CARDS.tide.title);
    await waitForFirstmateIdle(page);
    const open = await page.evaluate(() => window.infinitary.cards.list());
    const tide = open.find((card) => card.title === HELD_CARDS.tide.title);
    const berth = open.find((card) => card.title === HELD_CARDS.berth.title);
    if (!tide || !berth) throw new Error("The tide and berth cards are not both open");

    await test.step("the window stands with the tide card shown alone", async () => {
      await pushCards(app, [tide]);
      await expect(pager(page, 2)).toHaveCount(0);
      await expect(shownCard(page, HELD_CARDS.tide.title)).toBeVisible();
    });

    await test.step("one push takes the tide card away and brings the berth card while the person types: the stage stays empty until the box is emptied", async () => {
      await focusOn(input);
      await typeInto(input, "Ask the harbour ", { delay: KEY_DELAY_MS });
      await pushCards(app, [berth]);
      await typeInto(input, "master", { delay: KEY_DELAY_MS });
      await expect(shownCard(page, HELD_CARDS.tide.title)).toHaveCount(0);
      await expect(shownEntry(page)).toHaveCount(0);
      await input.fill("");
      await expect(shownCard(page, HELD_CARDS.berth.title)).toBeVisible();
    });
  } finally {
    await launched.close();
  }
});
