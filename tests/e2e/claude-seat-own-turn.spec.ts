import { test as base, expect, type Page } from "@playwright/test";
import { claudeQueued, launchClaudeSeat, say } from "./claudeSeat";
import { waitForFirstmateIdle } from "./crew";
import { mateBubble } from "./lastTurn";
import type { LaunchedApp } from "./launch";
import { resizeWindow } from "./layout";
import {
  ANSWER_PROMPT_MARKER,
  FM_SEAT_HOLD_MARKER,
  FM_SEAT_STEER_WORD,
  FM_SEAT_STEERED_TITLE,
  MOCK_ANSWER_TITLE,
  type MockProviderServer,
  startMockProvider,
} from "./mockProvider";
import { windowShot } from "./pictures";
import { shownCard } from "./stack";
import { type TailClient, tailClient } from "./tailClient";

/**
 * A message that reaches the Claude client as its turn closes: the client
 * answers it in a turn it starts by itself, which the first mate counts as
 * its own (INF-17886, the captain's "why you stayed idle after my last
 * message? why you weren't taking a turn?").
 */

type TailSeat = LaunchedApp & { mockProvider: MockProviderServer; client: TailClient };

const test = base.extend<{ seat: TailSeat }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured fixture signature.
  seat: async ({}, use) => {
    const mockProvider = await startMockProvider();
    const client = tailClient();
    let launched: LaunchedApp | undefined;
    try {
      launched = await launchClaudeSeat({ mockProvider, client: client.path });
      await resizeWindow(launched.app, launched.page, { width: 1200, height: 800 });
      await use({ ...launched, mockProvider, client });
    } finally {
      try {
        await launched?.close();
      } finally {
        await mockProvider.close();
      }
    }
  },
});

/** The captain's first message is answered, and the client's `idle` after it is held. */
async function closingTurn({ page, client }: TailSeat, then?: "exit"): Promise<void> {
  client.hold(then);
  await say(page, `why does the meter idle? ${ANSWER_PROMPT_MARKER}`);
  await expect(shownCard(page, MOCK_ANSWER_TITLE)).toBeVisible({ timeout: 45_000 });
  await expect.poll(client.holding, { timeout: 45_000 }).toBe(true);
}

const lastTurn = (page: Page) => page.evaluate(() => window.infinitary.conversation.lastTurn());

const times = (client: TailClient, words: string) =>
  client.handed().filter((line) => line.includes(words)).length;

test("a message sent as a turn closes shows the first mate working until it is answered, handed over once", async ({
  seat,
}, testInfo) => {
  const { app, page, mockProvider, homeDir, client } = seat;
  await closingTurn(seat);
  const asked = `how is everyone doing? ${FM_SEAT_HOLD_MARKER}`;
  await say(page, asked);
  // The client took it in a turn of its own, whose next step waits on the model.
  await expect.poll(() => mockProvider.heldFirstmate(), { timeout: 45_000 }).toBe(1);
  await windowShot(page, testInfo.outputPath("own-turn-working.png"));
  await expect(mateBubble(page)).toHaveAttribute("data-state", "working");

  // The window's link came back with pushes it could not replay, as the shell tells it.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send("inf:devices:this-mac", {
      role: "home",
      left: null,
      caughtUp: 1,
    });
  });
  // The strip's message is read again too, so the round is drawn from the answers.
  await expect
    .poll(async () => (await lastTurn(page))?.you, { timeout: 15_000 })
    .toContain(FM_SEAT_HOLD_MARKER);
  await windowShot(page, testInfo.outputPath("own-turn-after-reconnect.png"));
  await expect(mateBubble(page)).toHaveAttribute("data-state", "working");

  // A later message joins that turn, and a card may name both.
  await say(page, FM_SEAT_STEER_WORD);
  await expect
    .poll(() => claudeQueued(homeDir, FM_SEAT_STEER_WORD), { timeout: 30_000 })
    .toBe(true);
  mockProvider.releaseHeldFirstmate();
  await expect(shownCard(page, FM_SEAT_STEERED_TITLE)).toBeVisible({ timeout: 45_000 });
  await waitForFirstmateIdle(page);
  await expect.poll(async () => (await lastTurn(page))?.reply?.text ?? "").not.toBe("");
  await expect(mateBubble(page)).not.toHaveAttribute("data-state", "working");
  await windowShot(page, testInfo.outputPath("own-turn-answered.png"));
  expect(times(client, FM_SEAT_HOLD_MARKER)).toBe(1);
  expect(times(client, FM_SEAT_STEER_WORD)).toBe(1);
});

test("a message the client never took is handed over again and answered", async ({ seat }) => {
  const { page, mockProvider, client } = seat;
  await closingTurn(seat, "exit");
  await say(page, `how is everyone doing? ${FM_SEAT_HOLD_MARKER}`);
  await expect.poll(() => mockProvider.heldFirstmate(), { timeout: 45_000 }).toBe(1);
  expect(times(client, FM_SEAT_HOLD_MARKER)).toBe(2);
  await expect(mateBubble(page)).toHaveAttribute("data-state", "working");
});
