import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { SpokenConversation } from "../../renderer/src/voice/spokenConversation";
import { SpeechController } from "./speechController";
import type { SpeechResult } from "./macSpeech";

// INA-21: a reply belongs to its sender and stops at the conversation boundary.
describe("spoken reply across the conversation and native owner", () => {
  it("ignores another window and stops speech at document reload and disconnect", async () => {
    const window = Object.assign(new EventEmitter(), {
      webContents: new EventEmitter(),
      isFocused: () => true,
    });
    const started: string[] = [];
    let finish: ((result: SpeechResult) => void) | undefined;
    let stopped = 0;
    const owner = new SpeechController(
      {
        say: (text) => {
          started.push(text);
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
        stop: () => {
          stopped += 1;
          finish?.("cancelled");
        },
      },
      () => true,
    );
    const conversation = new SpokenConversation(
      (text) => {
        void owner.speak(window, text);
      },
      () => owner.stopFor(window),
    );
    conversation.setEligibility(true);
    conversation.beginInput("here");
    conversation.event({
      type: "user_turn",
      text: "Other question",
      askId: "other",
      spokenInputId: "other-window",
    });
    conversation.event({
      type: "firstmate_reply",
      text: "Other answer",
      askId: "other",
      spokenReplyId: "other-reply",
    });
    expect(started).toEqual([]);
    conversation.event({
      type: "user_turn",
      text: "My question",
      askId: "mine",
      spokenInputId: "here",
    });
    conversation.event({
      type: "firstmate_reply",
      text: "My answer",
      askId: "mine",
      spokenReplyId: "my-reply",
    });
    expect(started).toEqual(["My answer"]);
    window.webContents.emit("did-start-navigation", {}, "app://home", false, true);
    expect(stopped).toBe(1);
    conversation.disconnect();
    conversation.setEligibility(true);
    conversation.event({
      type: "firstmate_reply",
      text: "Old follow-up",
      askId: "mine",
      spokenReplyId: "old-followup",
    });
    expect(started).toEqual(["My answer"]);
  });
});
