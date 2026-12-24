import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import {
  CARD_MEDIA_PIECE_BYTES,
  cardMediaFileName,
  cardMediaUrl,
  cardPictureFileName,
  cardPictureUrl,
} from "../../src/shared/cardPictures";
import { MOVING_BOX, withSpaceBeforeMedia } from "../helpers/mp4Fixture";
import { scratchDir } from "../helpers/scratchDirs";
import { DEMO_CAPTION, DEMO_POSTER, DEMO_RECORDING } from "./demoFixtures";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { clickInBody, showCard } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * A card's demo recording in a window that controls another computer
 * (docs/view.md). The recording is longer than the one piece a request asks
 * of that computer, and its pictures all lie past that first piece, as a long
 * recording's later seconds do. Issue #2584: it stopped where its first piece
 * ended. Both apps run here, each with its own data, over the real device
 * connection.
 */

const TASK = "harbour-task";
const CARD_TITLE = "The harbour gate opens";
const RECORDING = withSpaceBeforeMedia(DEMO_RECORDING.bytes, CARD_MEDIA_PIECE_BYTES);

/** The first mate's computer before it starts: one card whose demo it keeps, as the host records a verified one. */
function seedHome(dir: string) {
  const posterId = `${TASK}-${"a".repeat(32)}`;
  const demoId = `${TASK}-${"b".repeat(32)}`;
  const db = openDatabase(dir);
  seedTask(new TaskService({ db, strict: true }), {
    id: TASK,
    title: "Open the harbour gate",
    status: "queued",
    startPolicy: "on-request",
  });
  new CardStore(db).upsert({
    id: "gate",
    author: "firstmate",
    priority: 50,
    meta: "harbour",
    status: "ready",
    createdAt: Date.now(),
    title: CARD_TITLE,
    body: `<figure data-inf-demo="${cardMediaUrl(demoId, "mp4")}" data-inf-demo-duration="${MOVING_BOX.durationMs}"><img src="${cardPictureUrl(posterId, "png")}" alt="${DEMO_POSTER.alt}"><figcaption>${DEMO_CAPTION}</figcaption></figure>`,
    pictures: [
      {
        id: posterId,
        alt: DEMO_POSTER.alt,
        width: DEMO_POSTER.width,
        height: DEMO_POSTER.height,
        group: 0,
        demo: {
          id: demoId,
          kind: "mp4",
          width: MOVING_BOX.width,
          height: MOVING_BOX.height,
          durationMs: MOVING_BOX.durationMs,
          bytes: RECORDING.length,
          sha256: createHash("sha256").update(RECORDING).digest("hex"),
        },
      },
    ],
    actions: [],
  });
  db.close();
  const kept = join(dir, "crewmates", TASK, "cards");
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, cardPictureFileName(posterId, "png")), DEMO_POSTER.bytes as Buffer);
  writeFileSync(join(kept, cardMediaFileName(demoId, "mp4")), RECORDING);
}

const playerState = (page: Page) =>
  page.locator("video[data-demo-video]").evaluate((video: HTMLVideoElement) => ({
    ended: video.ended,
    error: video.error?.message ?? null,
    pictures: video.getVideoPlaybackQuality().totalVideoFrames,
    time: Math.round(video.currentTime),
  }));

test("a card's recording over one piece plays to its end in a window on another computer, and again from a seek", async () => {
  test.setTimeout(120_000);
  const homeDir = scratchDir("infinitary-view-demo-home-");
  seedHome(homeDir);
  const home = await launchApp({
    userDataDir: homeDir,
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: "MacBook Pro" },
  });
  let view: LaunchedApp | undefined;
  try {
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    view = await launchApp({ env: { INFINITARY_DEVICE_NAME: "MacBook Air" } });
    const { page } = view;
    // Joining starts the window over as the other computer's, so the call is not awaited in it.
    await page.evaluate((link) => {
      void window.infinitary.devices.join(link);
    }, invite.link);
    await expect(page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
    );
    await showCard(page, CARD_TITLE);

    const atEnd = {
      ended: true,
      error: null,
      pictures: MOVING_BOX.frames,
      time: MOVING_BOX.durationMs / 1000,
    };
    await pressKey(
      cardBody(page, CARD_TITLE).getByRole("button", { name: "Play the demo, 3 seconds" }),
      "Enter",
    );
    await expect.poll(() => playerState(page), { timeout: 15_000 }).toEqual(atEnd);

    // Opened from its poster it rests; a second in by the slider's key, it plays on from there to the end.
    await page.keyboard.press("Escape");
    await expect(page.locator("video")).toHaveCount(0);
    await clickInBody(cardBody(page, CARD_TITLE).getByRole("img", { name: DEMO_POSTER.alt }));
    await pressKey(page.getByRole("slider", { name: "Seek" }), "ArrowRight");
    await expect
      .poll(() => playerState(page))
      .toMatchObject({ ended: false, error: null, time: 1 });
    await pressKey(page.getByRole("button", { name: "Play", exact: true }), "Enter");
    await expect
      .poll(() => playerState(page), { timeout: 15_000 })
      .toMatchObject({ ended: true, error: null, time: atEnd.time });
    expect((await playerState(page)).pictures).toBeGreaterThan(MOVING_BOX.frames / 2);
  } finally {
    await view?.close();
    await home.close();
  }
});
