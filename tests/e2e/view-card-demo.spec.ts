import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type Request, test } from "@playwright/test";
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
 * (docs/view.md). Each recording is longer than the one piece a read asks of
 * that computer, and its pictures all lie past that first piece, as a long
 * recording's later seconds do. Issue #2584: such a recording stopped where
 * its first piece ended. Both apps run here, each with its own data, over the
 * real device connection.
 */

const TASK = "harbour-task";

/** Its pictures start right past the first piece, near enough for the player to read on to them. */
const READ_ON = {
  title: "The harbour gate opens",
  recording: withSpaceBeforeMedia(DEMO_RECORDING.bytes, CARD_MEDIA_PIECE_BYTES),
  posterId: `${TASK}-${"a".repeat(32)}`,
  demoId: `${TASK}-${"b".repeat(32)}`,
};

/** Its pictures lie too far on for the player to read up to, so it asks a range from inside the fifth piece. */
const JUMPED_TO = {
  title: "The harbour gate closes",
  recording: withSpaceBeforeMedia(DEMO_RECORDING.bytes, 4.5 * CARD_MEDIA_PIECE_BYTES),
  posterId: `${TASK}-${"c".repeat(32)}`,
  demoId: `${TASK}-${"d".repeat(32)}`,
};

/** The first mate's computer before it starts: two cards whose demos it keeps, as the host records verified ones. */
function seedHome(dir: string) {
  const db = openDatabase(dir);
  seedTask(new TaskService({ db, strict: true }), {
    id: TASK,
    title: "Open the harbour gate",
    status: "queued",
    startPolicy: "on-request",
  });
  const cards = new CardStore(db);
  const kept = join(dir, "crewmates", TASK, "cards");
  mkdirSync(kept, { recursive: true });
  for (const { title, recording, posterId, demoId } of [READ_ON, JUMPED_TO]) {
    cards.upsert({
      id: demoId,
      author: "firstmate",
      priority: 50,
      meta: "harbour",
      status: "ready",
      createdAt: Date.now(),
      title,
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
            bytes: recording.length,
            sha256: createHash("sha256").update(recording).digest("hex"),
          },
        },
      ],
      actions: [],
    });
    writeFileSync(join(kept, cardPictureFileName(posterId, "png")), DEMO_POSTER.bytes as Buffer);
    writeFileSync(join(kept, cardMediaFileName(demoId, "mp4")), recording);
  }
  db.close();
}

const playerState = (page: Page) =>
  page.locator("video[data-demo-video]").evaluate((video: HTMLVideoElement) => ({
    ended: video.ended,
    error: video.error?.message ?? null,
    pictures: video.getVideoPlaybackQuality().totalVideoFrames,
    time: Math.round(video.currentTime),
  }));

test("a card's recording over one piece plays to its end in a window on another computer, and from a seek", async () => {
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
    const requests: Request[] = [];
    page.on("request", (request) => requests.push(request));
    const atEnd = {
      ended: true,
      error: null,
      pictures: MOVING_BOX.frames,
      time: MOVING_BOX.durationMs / 1000,
    };

    await test.step("plays on past the first piece to its end", async () => {
      await showCard(page, READ_ON.title);
      await pressKey(
        cardBody(page, READ_ON.title).getByRole("button", { name: "Play the demo, 3 seconds" }),
        "Enter",
      );
      await expect.poll(() => playerState(page), { timeout: 15_000 }).toEqual(atEnd);
      await page.keyboard.press("Escape");
      await expect(page.locator("video")).toHaveCount(0);
    });

    await test.step("plays from a seek, asking a range that starts inside a later piece", async () => {
      await showCard(page, JUMPED_TO.title);
      // Opened from its poster it rests until Play.
      await clickInBody(
        cardBody(page, JUMPED_TO.title).getByRole("img", { name: DEMO_POSTER.alt }),
      );
      await pressKey(page.getByRole("slider", { name: "Seek" }), "ArrowRight");
      await expect
        .poll(() => playerState(page))
        .toMatchObject({ ended: false, error: null, time: 1 });
      const resting = (await playerState(page)).pictures;
      await pressKey(page.getByRole("button", { name: "Play", exact: true }), "Enter");
      await expect
        .poll(() => playerState(page), { timeout: 15_000 })
        .toMatchObject({ ended: true, error: null, time: atEnd.time });
      // The player can say it ended having drawn nothing: two thirds of the pictures lie after the seek.
      expect((await playerState(page)).pictures - resting).toBeGreaterThan(MOVING_BOX.frames / 2);
      const ranges = requests
        .filter((request) => request.url() === cardMediaUrl(JUMPED_TO.demoId, "mp4"))
        .map((request) => request.headers().range);
      expect(ranges).toContain(`bytes=${4.5 * CARD_MEDIA_PIECE_BYTES}-`);
    });
  } finally {
    await view?.close();
    await home.close();
  }
});
