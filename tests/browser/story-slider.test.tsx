import { expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import {
  BODY,
  comparePairs,
  picturesDecoded,
  STAGE,
  STORY,
  showDrawnCard,
  TABLE,
} from "./comparePairs";
import { seededHome } from "./freshHome";
import { inCardBody } from "./stack";
import { openWindow } from "./window";

/**
 * INF-16998's approved plan (the captain: "the new mode should be the
 * default, ... a split view where we only show like one image, ... the left
 * half is before, the right half is after"): each changed view's pair opens
 * as one picture split by a line that follows a hover and stays where the
 * pointer left it, moves by keys and a sideways finger, and opens the viewer
 * on After at a still press. The layout of the story and each pair's switch
 * are owned by story-layout.test.tsx.
 */

test("a pair's line follows the mouse, the keys and a finger, and a still press opens After", async () => {
  const bridge = fakeBridge(await seededHome(STORY));
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:keyboard:offer", { ok: true });
  await page.viewport(1280, 1800);
  await openWindow(bridge);
  await showDrawnCard(TABLE);
  expect(await picturesDecoded(TABLE)).toBe(6);
  const pairs = () => comparePairs(TABLE);
  const viewerCount = () =>
    document.querySelector("[data-picture-viewer] [data-picture-count]")?.textContent ?? null;
  const lineAt = async (pair: number) => (await pairs())[pair]?.stage?.now;

  // Section: a hover moves the line with no press, and it stays where the
  // pointer leaves it.
  await commands.mousePathInFrame(BODY, STAGE(0), [
    { x: 0.5, y: 0.5 },
    { x: 0.3, y: 0.5 },
    { x: 0.2, y: 0.5 },
  ]);
  await expect.poll(() => lineAt(0)).toBe(20);
  await commands.mousePathInFrame(BODY, STAGE(0), [
    { x: 0.2, y: -0.4 },
    { x: 0.9, y: -0.4 },
  ]);
  await new Promise((done) => setTimeout(done, 300));
  expect((await pairs())[0]?.stage).toMatchObject({ now: 20, text: "Before 20%, After 80%" });
  expect(await lineAt(1)).toBe(50);

  // Section: a press that moves the line is no click; a still click opens
  // the viewer on After, with Before one arrow away.
  await commands.mousePathInFrame(
    BODY,
    STAGE(0),
    [
      { x: 0.5, y: 0.5 },
      { x: 0.6, y: 0.5 },
      { x: 0.8, y: 0.5 },
    ],
    true,
  );
  await expect.poll(() => lineAt(0)).toBe(80);
  await new Promise((done) => setTimeout(done, 300));
  expect(viewerCount()).toBeNull();
  await commands.clickInFrame(BODY, STAGE(0), { x: 0.5, y: 0.5 });
  await expect.poll(viewerCount).toBe("2 / 6 · After");
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(viewerCount).toBe("1 / 6 · Before");
  await userEvent.keyboard("{Escape}");
  await expect.poll(viewerCount).toBeNull();

  // Section: keys. The stage is one Tab stop: arrows move 10%, Shift and an
  // arrow 2%, Home shows all After, End all Before, Enter opens After.
  await inCardBody(TABLE, () =>
    document.querySelectorAll<HTMLElement>(".inf-compare-stage")[0]?.focus(),
  );
  await userEvent.keyboard("{Home}");
  await expect.poll(async () => (await pairs())[0]?.stage?.text).toBe("Before 0%, After 100%");
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(() => lineAt(0)).toBe(10);
  await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await expect.poll(() => lineAt(0)).toBe(12);
  await userEvent.keyboard("{End}");
  await expect.poll(() => lineAt(0)).toBe(100);
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(() => lineAt(0)).toBe(90);
  await userEvent.keyboard("{Enter}");
  await expect.poll(viewerCount).toBe("2 / 6 · After");
  await userEvent.keyboard("{Escape}");
  await expect.poll(viewerCount).toBeNull();

  // Section: a sideways finger moves the line; an up-down one leaves it.
  // The mouse rests beside the card first: once the page scrolls, the browser moves a hover to
  // whatever comes under a mouse resting on the card, so a resting mouse there would move the line.
  await commands.mousePathInFrame(BODY, STAGE(1), [{ x: -0.2, y: 0.5 }]);
  await commands.touchPathInFrame(BODY, STAGE(1), [
    { x: 0.5, y: 0.5 },
    { x: 0.55, y: 0.5 },
    { x: 0.65, y: 0.5 },
    { x: 0.75, y: 0.5 },
  ]);
  await expect.poll(() => lineAt(1)).toBe(75);
  await commands.touchPathInFrame(BODY, STAGE(1), [
    { x: 0.3, y: 0.7 },
    { x: 0.3, y: 0.5 },
    { x: 0.3, y: 0.3 },
  ]);
  await new Promise((done) => setTimeout(done, 300));
  expect(await lineAt(1)).toBe(75);
  expect(viewerCount()).toBeNull();
  // A still tap opens the viewer on After, as a still click does.
  await commands.touchPathInFrame(BODY, STAGE(1), [{ x: 0.4, y: 0.5 }]);
  await expect.poll(viewerCount).toBe("4 / 6 · After");
  expect(await lineAt(1)).toBe(75);
  await userEvent.keyboard("{Escape}");
  await expect.poll(viewerCount).toBeNull();

  // The line's own keys stay in the card; only the lone Shift reached the window's keys.
  expect(bridge.requests("inf:keyboard:offer").map((request) => request[0].key)).toEqual(["Shift"]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
