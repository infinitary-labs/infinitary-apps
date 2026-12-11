import { expect, test } from "vitest";
import { FOLLOW_EVERY_MS } from "../../src/renderer/src/devices/useFollowAdded";
import { fakeBridge } from "./bridge";
import { chooseAtWelcome, shown, unansweredOf } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INF-9668, the intermittent timeout of tests/e2e/join-by-address.spec.ts's first launch beside
 * the command its window started: the window's first answer from the shell came while that
 * command was still starting, and Paste its link and Join by its address stayed unavailable
 * until the welcome's next five-second ask, past the journey's five-second wait after it picked
 * One already running. While the shell's answer offers no join, the window asks again within a
 * second, so both chips follow the answer once the command has welcomed the window.
 * The answer that stays starting is join-set-up-starting.test.tsx's.
 */

test("once the command the window started welcomes it, both joins are offered before the five-second ask", async () => {
  const home = freshHome();
  const bridge = fakeBridge(home);
  // The shell's answer while the command this window started has not welcomed it yet.
  bridge.answer("inf:devices:follow-added", {
    followed: false,
    follows: false,
    joins: false,
    pastes: false,
    outside: false,
  });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => bridge.requests("inf:devices:follow-added").length).toBeGreaterThan(0);
  // Right after that first answer, the command welcomed the window: the shell's next reading
  // offers both joins.
  bridge.answer("inf:devices:follow-added", {
    followed: false,
    follows: true,
    joins: true,
    pastes: true,
    outside: false,
  });
  await chooseAtWelcome("running");
  const paste = (await shown("[data-join-chip]")) as HTMLButtonElement;
  const byAddress = (await shown("[data-join-address-chip]")) as HTMLButtonElement;
  await expect
    .poll(() => [paste.disabled, byAddress.disabled], { timeout: FOLLOW_EVERY_MS / 2 })
    .toEqual([false, false]);
  expect(unansweredOf(bridge)).toEqual([]);
});
