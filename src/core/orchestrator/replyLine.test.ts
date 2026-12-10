import { AUTOMATIC_EMOTE_WORDS } from "@shared/emotes";
import { describe, expect, it } from "vitest";
import { replyLine, replyWords, startedReply } from "./replyLine";

// INF-772's plan, the captain's Approve and build: the closing words first,
// today's typed line as the fallback, and no line when nothing took effect.
// INF-4453, the captain's words: "any turn ending reply should count as the
// line and show up", so closing words are the line even when nothing else did.
describe("the reply line beside the captain's last message", () => {
  it("is the turn's closing words whenever something took effect", () => {
    const closing = "Started the alpha release.";
    for (const facts of [
      { acted: true },
      { latest: "Cut the alpha?", acted: true },
      { app: startedReply("Promote the alpha"), acted: true },
      { app: AUTOMATIC_EMOTE_WORDS.tuck },
    ]) {
      expect(replyLine({ ...facts, closing })).toBe(closing);
    }
  });

  it("keeps the closing words on one line, cutting none of them", () => {
    expect(replyLine({ closing: "  Filed INF-9.\n\nStarted it. ", acted: true })).toBe(
      "Filed INF-9. Started it.",
    );
  });

  it("falls back to the typed line when the turn closed with no words", () => {
    for (const closing of [undefined, "", " \n "]) {
      expect(replyLine({ closing, latest: "Cut the alpha?", app: "Noted", acted: true })).toBe(
        "Cut the alpha?",
      );
      expect(replyLine({ closing, app: startedReply("Promote the alpha"), acted: true })).toBe(
        "Started: Promote the alpha",
      );
      expect(replyLine({ closing, acted: true })).toBe("Got it");
    }
  });

  it("is the closing words of a turn that only talked", () => {
    expect(replyLine({ closing: "The alpha is\n1.4-alpha.2. " })).toBe("The alpha is 1.4-alpha.2.");
  });

  it("shows no line when the turn closed with no words and nothing took effect", () => {
    for (const closing of [undefined, "", " \n "]) expect(replyLine({ closing })).toBeUndefined();
  });
});

// INF-1103, the captain's Approve and build on INF-1102's plan: the reply
// is shown "As the first mate wrote them, with their line breaks", now in
// the conversation.
describe("the reply's words as written, for the conversation", () => {
  it("keeps the closing words' line breaks when they are the line", () => {
    const closing =
      "I've started a read-only crewmate. It's looking at:\n- which Linux checks run today;\n- the security risk.\n";
    expect(replyWords({ closing, acted: true })).toBe(closing.trim());
    expect(replyWords({ closing })).toBe(closing.trim());
    expect(replyLine({ closing, acted: true })).toBe(
      "I've started a read-only crewmate. It's looking at: - which Linux checks run today; - the security risk.",
    );
  });

  it("issue #392: keeps single-line authored words but never marks generated receipts as authored", () => {
    const words = "Use the **release** checklist.";
    expect(replyWords({ closing: ` ${words} `, acted: true })).toBe(words);
    expect(replyWords({ closing: " \n ", latest: words, acted: true })).toBeUndefined();
    expect(replyWords({ app: startedReply(words), acted: true })).toBeUndefined();
    expect(replyWords({ closing: " \n " })).toBeUndefined();
  });
});
