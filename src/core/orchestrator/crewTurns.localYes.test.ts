import { said } from "@shared/i18n/said";
import { expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { LocalYesRefusal } from "../policy/localYes";
import { laneTurnText } from "./wakes";

fakeCrewTimersEachTest();

/**
 * A running task whose computer stops taking its words for want of its
 * person's yes - the yes ran out after 8 hours, the person ended it, or the
 * policy began asking mid-task (INF-10846's approved plan; docs/managed-policy.md,
 * "A yes on this computer"): the task waits, open, and its timeline reads
 * "Waiting for a yes on <computer>"; its words go again at the lane's next
 * sweep and carry on once the person says yes.
 */
it("holds a turn its computer refused for want of a yes, and gives its words again once allowed", async () => {
  const crewmate = fakeCrewmate();
  const { supervisor, tasks, inbox } = setup(crewmate);
  const { taskId } = await supervisor.intake.commission({ title: "Meter", intent: intentOf("go") });
  await tick();
  crewmate.finishPrompt();
  await tick();

  const prompt = crewmate.prompt;
  let yes = false;
  crewmate.prompt = (text, images, order) => {
    if (yes) return prompt(text, images, order);
    crewmate.promptCalls.push(text);
    return Promise.reject(
      new LocalYesRefusal({ kind: "local-yes", state: "waiting", computer: "Mac mini" }),
    );
  };
  await supervisor.steer.steerFromCrewmateTab(taskId, "Keep the old meter too.");
  await tick();

  expect(tasks.get(taskId)).toMatchObject({ status: "active" });
  const waiting = tasks
    .timeline(taskId)
    .filter((event) => event.text === "Waiting for a yes on Mac mini.");
  expect(waiting).toHaveLength(1);
  expect(waiting[0]?.data).toMatchObject({
    said: said("localYesWaitingOn", { computer: "Mac mini" }),
  });
  const tried = crewmate.promptCalls.length;
  expect(crewmate.promptCalls.at(-1)).toContain("Keep the old meter too.");
  // The lane holds the words until its next sweep: nothing asks again at once.
  expect(supervisor.facts.laneHold(taskId)).toEqual({ kind: "local-yes", computer: "Mac mini" });
  expect(
    inbox.allFor(taskId).some((row) => laneTurnText([row]).includes("Keep the old meter too.")),
  ).toBe(true);

  // Still waiting at the next sweep: tried once more, said once.
  vi.setSystemTime(Date.now() + 60_000);
  await supervisor.watch.sweepTaskLane(taskId, Date.now());
  await tick();
  expect(crewmate.promptCalls).toHaveLength(tried + 1);
  expect(
    tasks.timeline(taskId).filter((event) => event.text === "Waiting for a yes on Mac mini."),
  ).toHaveLength(1);

  // The person there allows: the next sweep hands the same words over and the task carries on.
  yes = true;
  vi.setSystemTime(Date.now() + 60_000);
  await supervisor.watch.sweepTaskLane(taskId, Date.now());
  await tick();
  expect(crewmate.promptCalls).toHaveLength(tried + 2);
  expect(crewmate.promptCalls.at(-1)).toContain("Keep the old meter too.");
  expect(supervisor.facts.laneHold(taskId)).toBeUndefined();
  crewmate.finishPrompt();
  await tick();
  expect(tasks.get(taskId)).toMatchObject({ status: "active" });
});
