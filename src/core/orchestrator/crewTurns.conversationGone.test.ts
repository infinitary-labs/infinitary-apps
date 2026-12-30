import { expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { ConversationGoneError } from "../session/session";
import { crewmateRestartText } from "./crewSession";

fakeCrewTimersEachTest();

const LOST = "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const NEW = "7d1e2f30-4a5b-4c6d-8e9f-a0b1c2d3e4f5";

/**
 * #1682 second review, fault 2: a local Claude command that no longer had an
 * idle task's conversation ended the task as failed at its next message,
 * though the app promises a retry in a new conversation.
 */
it("keeps a task open when its idle conversation is gone, and sends the words again in a new one that says so", async () => {
  const crewmate = fakeCrewmate({
    sessionId: LOST,
    resume: { backend: "claude", sessionId: LOST },
  });
  const { supervisor, tasks } = setup(crewmate, {
    alsoServes: ["claude"],
    bind: async (accountId) => ({ backend: "claude", accountId: accountId ?? "" }),
  });
  const { taskId } = await supervisor.intake.commission({
    title: "Meter",
    intent: intentOf("count the rivets"),
  });
  await tick();
  crewmate.finishPrompt();
  await tick();

  const { prompt } = crewmate;
  crewmate.prompt = (text) => {
    crewmate.promptCalls.push(text);
    crewmate.resume = () => ({ backend: "claude", sessionId: NEW });
    crewmate.prompt = prompt;
    return Promise.reject(new ConversationGoneError("Claude could not reopen this conversation."));
  };
  await supervisor.steer.steerFromCrewmateTab(taskId, "Keep the old meter too.");
  await tick();
  expect(tasks.get(taskId)).toMatchObject({ status: "active", sessionFile: NEW });
  expect(
    tasks
      .timeline(taskId)
      .filter((event) => event.kind === "note")
      .map((event) => event.text),
  ).toContain("its earlier conversation could not be reopened, so it starts a fresh one");

  vi.setSystemTime(Date.now() + 60_000);
  await supervisor.watch.sweepTaskLane(taskId, Date.now());
  await tick();
  const [, , again = ""] = crewmate.promptCalls;
  const [why = ""] = crewmateRestartText({
    restart: { from: LOST, changed: "unopenable" },
    taskKey: tasks.get(taskId)?.key ?? "",
  }).split("\n\n");
  expect(again).toContain(why);
  expect(again).toContain("count the rivets");
  expect(again).toContain("Keep the old meter too.");
  crewmate.finishPrompt();
  await tick();
  expect(tasks.get(taskId)?.status).toBe("active");
  expect(crewmate.promptCalls).toHaveLength(3);
});
