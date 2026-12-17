import { describe, expect, it } from "vitest";
import { SpokenConversation } from "./spokenConversation";

// INA-21: only the window that sent the active input may speak its fresh reply.
describe("spoken conversation attribution", () => {
  it("speaks only the reply to this window's latest accepted input", () => {
    const started: string[] = [];
    const c = new SpokenConversation(
      (text) => started.push(text),
      () => {},
    );
    c.setEligibility(true);
    c.beginInput("here");
    c.event({
      type: "user_turn",
      text: "Another question",
      askId: "other",
      spokenInputId: "elsewhere",
    });
    c.event({
      type: "firstmate_reply",
      text: "Another answer",
      askId: "other",
      spokenReplyId: "r1",
    });
    c.event({ type: "user_turn", text: "My question", askId: "mine", spokenInputId: "here" });
    c.event({
      type: "firstmate_reply",
      text: "Short",
      words: "My complete answer.",
      askId: "mine",
      spokenReplyId: "r2",
    });
    expect(started).toEqual(["My complete answer."]);
    c.event({
      type: "firstmate_reply",
      text: "Updated",
      words: "My complete answer.\n\nThe update is ready.",
      spokenWords: "The update is ready.",
      askId: "mine",
      spokenReplyId: "update",
    });
    expect(started).toEqual(["My complete answer.", "The update is ready."]);
    c.event({
      type: "user_turn",
      text: "Newer question",
      askId: "newer",
      spokenInputId: "elsewhere",
    });
    c.event({ type: "firstmate_reply", text: "Old follow-up", askId: "mine", spokenReplyId: "r3" });
    expect(started).toEqual(["My complete answer.", "The update is ready."]);
  });

  it("speaks a fresh delivery status only for the active conversation", () => {
    const started: string[] = [];
    const c = new SpokenConversation(
      (text) => started.push(text),
      () => {},
    );
    c.setEligibility(true);
    c.beginInput("here");
    c.event({
      type: "user_turn",
      text: "Where is the report?",
      askId: "mine",
      spokenInputId: "here",
    });
    c.event({
      type: "firstmate_state",
      busy: false,
      spokenStatus: { askId: "other", text: "Still working on this", id: "wrong" },
    });
    c.event({ type: "firstmate_state", busy: false });
    c.event({
      type: "firstmate_state",
      busy: false,
      spokenStatus: { askId: "mine", text: "Still working on this", id: "fresh" },
    });
    c.event({
      type: "firstmate_state",
      busy: false,
      spokenStatus: { askId: "mine", text: "Still working on this", id: "fresh" },
    });
    expect(started).toEqual(["Still working on this"]);
  });

  it("does not arm inputs started while muted or after disconnection", () => {
    const started: string[] = [];
    const c = new SpokenConversation(
      (text) => started.push(text),
      () => {},
    );
    c.beginInput("muted");
    c.setEligibility(true);
    c.event({ type: "user_turn", text: "Question", askId: "q1", spokenInputId: "muted" });
    c.event({ type: "firstmate_reply", text: "Answer", askId: "q1", spokenReplyId: "r1" });
    c.beginInput("old");
    c.disconnect();
    c.setEligibility(true);
    c.event({ type: "user_turn", text: "Question", askId: "q2", spokenInputId: "old" });
    c.event({ type: "firstmate_reply", text: "Answer", askId: "q2", spokenReplyId: "r2" });
    expect(started).toEqual([]);
  });
});
