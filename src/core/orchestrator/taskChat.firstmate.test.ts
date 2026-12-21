/**
 * The first mate's side of a backlog task's chat (docs/card-threads.md,
 * "Chat about a backlog task"). Issue #1298 asks that chatting about a
 * backlog task "must not start it", so a reply under the chat card reaches
 * the first mate as talk about that task, told to leave it where it waits.
 */

import { describe, expect, it } from "vitest";
import {
  decodeContext,
  drained,
  fakeClockEachTest,
  setup,
} from "../../../tests/helpers/firstmateHarness";

fakeClockEachTest();

const ASK = "Chart the harbour before the spring tides.";
const CAPTAIN_SAYS = "Should it cover the north channel too?";

describe("a reply under a backlog task's chat", () => {
  it("reaches the first mate as the captain's chat about that task, which stays unstarted", async () => {
    const h = setup();
    const task = h.supervisor.intake.plan({
      title: "Chart the harbour",
      intent: { goal: ASK, userWords: ASK },
    });
    const key = h.tasks.get(task.id)?.key || task.id;
    const opened = h.supervisor.hostOps.chatFromRecord(task.id);
    if (!opened.ok) throw new Error(opened.text);

    h.supervisor.cardActions.replyToCard(opened.cardId, CAPTAIN_SAYS);
    await drained(h.session, 1);

    const about = decodeContext(h.session.prompts[0] as string).about;
    expect(about).toContain(`about: card card-task-chat-${task.id}`);
    expect(about).toContain(`the captain's chat about ${key} before it starts`);
    expect(about).toContain("leave it where it waits unless they ask to start it");
    expect(about).toContain("its crewmate reads this thread in its brief when it starts");
    expect(h.supervisor.cards.thread(opened.cardId).messages.at(-1)).toMatchObject({
      who: "captain",
      text: CAPTAIN_SAYS,
    });
    expect(h.tasks.get(task.id)).toMatchObject({ status: "open", startPolicy: "on-request" });
  });

  it("no longer tells the first mate to keep the task waiting once it has started", async () => {
    const h = setup();
    const task = h.supervisor.intake.plan({
      title: "Chart the harbour",
      intent: { goal: ASK, userWords: ASK },
    });
    const opened = h.supervisor.hostOps.chatFromRecord(task.id);
    if (!opened.ok) throw new Error(opened.text);
    // The task's start as the host records it once a crewmate begins.
    h.tasks.starts.dispatch(task.id, {
      workspace: { repoDir: "", worktreeDir: "", branch: "" },
      accountId: null,
      assignee: "crewmate",
    });
    expect(h.tasks.get(task.id)?.status).toBe("active");

    h.supervisor.cardActions.replyToCard(opened.cardId, CAPTAIN_SAYS);
    await drained(h.session, 1);

    const about = decodeContext(h.session.prompts.at(-1) as string).about;
    expect(about).toContain(`about: card card-task-chat-${task.id}`);
    expect(about).not.toContain("before it starts");
    expect(about).not.toContain("leave it where it waits");
  });
});
