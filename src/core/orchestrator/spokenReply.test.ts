import { describe, expect, it, vi } from "vitest";
import {
  drained,
  heldContext,
  notifyProse,
  setup,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";

// INA-21: the complete authored answer remains readable beside the short reply line.
describe("authored first mate replies", () => {
  it("ties a fresh message receipt to the sending window without keeping its token in history", async () => {
    const f = setup({ silent: true });
    await f.agent.converse({
      text: "What happened to the report?",
      spokenInputId: "window-input-1",
    });
    expect(f.events).toContainEqual(
      expect.objectContaining({
        type: "user_turn",
        spokenInputId: "window-input-1",
        askId: expect.any(String),
      }),
    );
    expect(f.tasks.capture.lastTurn()).not.toHaveProperty("spokenInputId");
    f.session.emitTurnEnd("Checking the report.");
    f.session.resolveNextPrompt();
  });

  it("ties a card-thread input receipt to the window that sent it", async () => {
    const f = setup({ silent: true });
    f.supervisor.addFirstmateCard({
      title: "Report",
      body: "<p>The check is pending.</p>",
      actions: [],
    });
    const card = f.supervisor.cards.snapshot()[0];
    if (!card) throw new Error("Expected the report card");
    f.supervisor.cardActions.replyFromView(
      card.id,
      { text: "What happened?", spokenInputId: "thread-input-1" },
      undefined,
      null,
    );
    await vi.waitFor(() =>
      expect(f.events).toContainEqual(
        expect.objectContaining({
          type: "user_turn",
          spokenInputId: "thread-input-1",
          askId: expect.any(String),
        }),
      ),
    );
    f.session.emitTurnEnd("Checking the report.");
    f.session.resolveNextPrompt();
  });

  it("keeps the answer-missing retry when only supplemental speech is prepared", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("What happened to the report?");
    await toolsOf(f.specs).get("compose_reply")?.execute("answer", {
      text: "The report is ready. No other action is needed.",
    });
    f.session.emitTurnEnd("The report is ready.");
    f.session.resolveNextPrompt();
    const receipt = f.events.find((event) => event.type === "user_turn");
    if (!receipt || receipt.type !== "user_turn" || !receipt.askId)
      throw new Error("Missing input receipt");
    await vi.waitFor(() =>
      expect(f.tasks.capture.getAsk(receipt.askId!)?.delivery).toBe("retrying"),
    );
    expect(f.tasks.capture.getAsk(receipt.askId)?.acceptedAt).toBeNull();
  });

  it("attributes a relevant follow-up to the still-current ask", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("What happened to the report?");
    const receipt = f.events.find((event) => event.type === "user_turn");
    if (!receipt || receipt.type !== "user_turn" || !receipt.askId)
      throw new Error("Missing input receipt");
    const askId = receipt.askId;
    await toolsOf(f.specs).get("emit_card")?.execute("card", {
      title: "Report check started",
      body: "<p>The report is being checked.</p>",
      actions: [],
    });
    f.session.emitTurnEnd("The report check started.");
    f.session.resolveNextPrompt();
    await vi.waitFor(() => expect(f.agent.isBusy()).toBe(false));
    notifyProse(f.db, f.agent, "[fm-op] The report check is finished.", "crewmate-report");
    await drained(f.session, 2);
    expect(heldContext(f.session.prompts).current_conversation_ask).toEqual({ ask_id: askId });
    await toolsOf(f.specs).get("compose_reply")?.execute("followup", {
      ask_id: askId,
      text: "The report check finished. No changes are needed.",
    });
    f.session.emitTurnEnd("The report check is finished.");
    f.session.resolveNextPrompt();
    await vi.waitFor(() =>
      expect(f.events).toContainEqual(
        expect.objectContaining({
          type: "firstmate_reply",
          askId,
          spokenReplyId: expect.any(String),
          words: "The report check finished. No changes are needed.",
        }),
      ),
    );
  });

  it("does not attach a follow-up to an older ask after a new message", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("What happened to the report?");
    const first = f.events.find((event) => event.type === "user_turn");
    if (!first || first.type !== "user_turn" || !first.askId)
      throw new Error("Missing input receipt");
    await toolsOf(f.specs).get("emit_card")?.execute("card", {
      title: "Report check started",
      body: "<p>The report is being checked.</p>",
      actions: [],
    });
    f.session.emitTurnEnd("The report check started.");
    f.session.resolveNextPrompt();
    await vi.waitFor(() => expect(f.agent.isBusy()).toBe(false));
    await f.agent.converse("What is the next step?");
    await toolsOf(f.specs).get("emit_card")?.execute("next", {
      title: "Next step",
      body: "<p>Wait for the check.</p>",
      actions: [],
    });
    f.session.emitTurnEnd("Wait for the check.");
    f.session.resolveNextPrompt();
    await vi.waitFor(() => expect(f.agent.isBusy()).toBe(false));
    notifyProse(f.db, f.agent, "[fm-op] The report check is finished.", "crewmate-report");
    await drained(f.session, 3);
    await toolsOf(f.specs).get("compose_reply")?.execute("old", {
      ask_id: first.askId,
      text: "The report check finished.",
    });
    f.session.emitTurnEnd("The report check finished.");
    f.session.resolveNextPrompt();
    await vi.waitFor(() => expect(f.agent.isBusy()).toBe(false));
    expect(
      f.events.filter((event) => event.type === "firstmate_reply" && event.spokenReplyId),
    ).toEqual([]);
  });

  it("keeps a standalone answer with the short line when the turn settles", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("What happened to the report?");
    const tools = toolsOf(f.specs);
    await tools.get("emit_card")?.execute("card", {
      title: "Report check incomplete",
      body: "<p>The last page could not be opened.</p>",
      actions: [],
    });
    const tool = tools.get("compose_reply");
    expect(tool).toBeDefined();
    await tool?.execute("answer", {
      text: "I checked the report. The last page did not open, so the check is not finished. I will try that page again.",
    });
    f.session.emitTurnEnd("The report check is incomplete.");
    f.session.resolveNextPrompt();
    await vi.waitFor(() => expect(f.agent.isBusy()).toBe(false));
    expect(f.tasks.capture.lastTurn()?.reply).toMatchObject({
      text: "The report check is incomplete.",
      words:
        "I checked the report. The last page did not open, so the check is not finished. I will try that page again.",
    });
    const receipt = f.events.find((event) => event.type === "user_turn");
    if (!receipt || receipt.type !== "user_turn" || !receipt.askId)
      throw new Error("Missing input receipt");
    expect(f.events).toContainEqual(
      expect.objectContaining({
        type: "firstmate_reply",
        askId: receipt.askId,
        spokenReplyId: expect.any(String),
        words:
          "I checked the report. The last page did not open, so the check is not finished. I will try that page again.",
      }),
    );
    expect(f.tasks.capture.getAsk(receipt.askId)).toMatchObject({
      delivery: "covered",
      acceptedAt: null,
      answeredAt: null,
    });
  });
});
