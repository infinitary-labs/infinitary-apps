import { expect, it } from "vitest";
import { createTrailSlots } from "./queues";

// A sign-in on its own queue says nothing into the slot of an Automation change
// waiting on its first read (review of the Jev key fix).
it("keeps what one change says out of the slot of a change running beside it", async () => {
  const { automation, say } = createTrailSlots();
  const automationSlot: { said?: string } = {};
  const signInSlot: { said?: string } = {};
  let finish: () => void = () => undefined;
  const waiting = automation.within(automationSlot, async () => {
    say("Paused Morning digest.");
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  await automation.within(signInSlot, async () => say("Inbox turned on."));
  finish();
  await waiting;
  expect(automationSlot.said).toBe("Paused Morning digest.");
  expect(signInSlot.said).toBe("Inbox turned on.");
  say("outside any change");
  expect(automationSlot.said).toBe("Paused Morning digest.");
});
