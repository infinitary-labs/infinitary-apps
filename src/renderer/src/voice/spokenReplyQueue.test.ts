import { describe, expect, it } from "vitest";
import { SpokenReplyQueue } from "./spokenReplyQueue";

// INA-21: only a fresh reply to the active conversation may start automatically.
describe("spoken reply routing", () => {
  it("starts a fresh eligible reply once, even if its event is delivered again", () => {
    const started: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => started.push(text),
      () => {},
    );
    queue.setEligibility(true);
    queue.activate("ask-1");
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    expect(started).toEqual(["The report is ready."]);
  });

  it("does not play a reply received while ineligible after eligibility returns", () => {
    const started: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => started.push(text),
      () => {},
    );
    queue.activate("ask-1");
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    queue.setEligibility(true);
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    expect(started).toEqual([]);
  });

  it("does not play an unseen earlier reply after muting or losing foreground", () => {
    const started: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => started.push(text),
      () => {},
    );
    queue.setEligibility(true);
    queue.activate("ask-1");
    queue.setEligibility(false);
    queue.setEligibility(true);
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    expect(started).toEqual([]);
  });

  it("does not arm a message sent while muted for later playback", () => {
    const started: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => started.push(text),
      () => {},
    );
    queue.activate("ask-1");
    queue.setEligibility(true);
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    expect(started).toEqual([]);
  });

  it("stops on interruption and only replays by an explicit request", () => {
    const actions: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => actions.push(text),
      () => actions.push("stop"),
    );
    queue.setEligibility(true);
    queue.activate("ask-1");
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    queue.interrupt();
    queue.replay();
    expect(actions).toEqual(["The report is ready.", "stop", "The report is ready."]);
  });

  it("plays a new identity even when its words match an earlier reply", () => {
    const actions: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => actions.push(text),
      () => actions.push("stop"),
    );
    queue.setEligibility(true);
    queue.activate("ask-1");
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    queue.receive({ id: "reply-2", askId: "ask-1", text: "The report is ready." });
    expect(actions).toEqual(["The report is ready.", "stop", "The report is ready."]);
  });

  it("does not play an older unseen reply after reconnecting", () => {
    const started: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => started.push(text),
      () => {},
    );
    queue.setEligibility(true);
    queue.activate("ask-1");
    queue.disconnect();
    queue.setEligibility(true);
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    expect(started).toEqual([]);
  });

  it("never plays a reply for another conversation", () => {
    const started: string[] = [];
    const queue = new SpokenReplyQueue(
      (text) => started.push(text),
      () => {},
    );
    queue.setEligibility(true);
    queue.activate("ask-2");
    queue.receive({ id: "reply-1", askId: "ask-1", text: "The report is ready." });
    expect(started).toEqual([]);
  });
});
