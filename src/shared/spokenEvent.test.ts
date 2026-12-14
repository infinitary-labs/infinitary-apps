import { describe, expect, it } from "vitest";
import { withoutReplayedSpeech } from "./events";

// INA-21: reconnecting must not autoplay replies from the missed event stream.
describe("replayed speech events", () => {
  it("keeps readable words but removes automatic-play identities from a replay", () => {
    const input = {
      type: "user_turn",
      text: "Is the report ready?",
      askId: "ask-1",
      spokenInputId: "send-1",
    };
    const reply = {
      type: "firstmate_reply",
      text: "Ready",
      words: "The report is ready.",
      askId: "ask-1",
      spokenReplyId: "reply-1",
      spokenWords: "The report is ready.",
    };
    expect(withoutReplayedSpeech("inf:event", input, true)).toEqual({
      type: "user_turn",
      text: input.text,
      askId: "ask-1",
    });
    expect(withoutReplayedSpeech("inf:event", reply, true)).toEqual({
      type: "firstmate_reply",
      text: reply.text,
      words: reply.words,
      askId: "ask-1",
    });
    expect(withoutReplayedSpeech("inf:event", reply, false)).toEqual(reply);
    expect(
      withoutReplayedSpeech(
        "inf:event",
        {
          type: "firstmate_speech",
          askId: "ask-1",
          text: "Still working on this",
          spokenReplyId: "status-1",
        },
        true,
      ),
    ).toEqual({ type: "firstmate_speech", askId: "ask-1", text: "Still working on this" });
  });
});
