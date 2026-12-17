import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fmEventSchema, withoutReplayedSpeech } from "./events";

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
          type: "firstmate_state",
          busy: false,
          spokenStatus: { askId: "ask-1", text: "Still working on this", id: "status-1" },
        },
        true,
      ),
    ).toEqual({ type: "firstmate_state", busy: false });
  });

  it("lets an older batch reader keep the written reply and idle signal", () => {
    const olderBatch = z.array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("firstmate_reply"), text: z.string() }),
        z.object({ type: z.literal("firstmate_state"), busy: z.boolean() }),
      ]),
    );
    const batch = [
      { type: "firstmate_reply", text: "Checking the report." },
      {
        type: "firstmate_state",
        busy: false,
        spokenStatus: { askId: "ask-1", text: "Still working on this", id: "status-1" },
      },
    ];
    expect(z.array(fmEventSchema).parse(batch)).toEqual(batch);
    expect(olderBatch.parse(batch)).toEqual([
      { type: "firstmate_reply", text: "Checking the report." },
      { type: "firstmate_state", busy: false },
    ]);
  });
});
