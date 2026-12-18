import { expect, test } from "vitest";
import {
  CREWMATE_STATS_TASK,
  CREWMATE_STATS_UNKNOWN_WINDOW_TASK,
} from "../fixtures/crewmateTabStats";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

test("the Crewmate status line shows the last request's speed and context fill from the session", async () => {
  const bridge = fakeBridge(subscribed(await seededHome()));
  await openSize();
  await openWindow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openCrewmateView(CREWMATE_STATS_TASK);
  await stageAtRest();
  await expect
    .poll(() => document.querySelector("[data-crew-status]")?.getAttribute("data-crew-status"))
    .toBe("idle");
  await expect
    .poll(() => document.querySelector("[data-crew-speed]")?.textContent)
    .toBe("~50 tok/s");
  await expect
    .poll(() => document.querySelector("[data-crew-context]")?.textContent)
    .toBe("Context 142.5k of 262.1k (54%)");

  useShellStore.getState().closeCrewmateView(CREWMATE_STATS_TASK);
  useShellStore.getState().openCrewmateView(CREWMATE_STATS_UNKNOWN_WINDOW_TASK);
  await stageAtRest();
  await expect
    .poll(() => document.querySelector("[data-crew-context]")?.textContent)
    .toBe("Context 142.5k");
  expect(document.querySelector("[data-crew-speed]")).toBeNull();
});
