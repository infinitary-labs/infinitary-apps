import { readFileSync } from "node:fs";
import { CONVERSE_TEXT_MAX_CHARS } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { drained, fakeClockEachTest, setup } from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { prepareComposerTurn } from "../composerTurn";
import { initOverflowDir } from "../overflow";

// Intent: pasted words reach the first mate whole within the main message's
// combined send limit; over it, and in replies, the preview policy stays.
// The fixture is an excerpt of the composer's documented keys, wrapped as a
// copied document: this file owns the requested 3,000-character, 46-line case.
const paste = readFileSync("tests/fixtures/composer/pasted-message.txt", "utf8");

fakeClockEachTest();

describe("pasted words delivered to the first mate", () => {
  it("delivers a 3,000-character, 46-line paste whole and retains its file and pointer", async () => {
    const h = setup();
    initOverflowDir(scratchDir("whole-paste-"));
    expect(paste.length).toBe(3_000);
    expect(paste.split("\n")).toHaveLength(46);
    const turn = prepareComposerTurn({ text: "Explain these keys.", files: [{ text: paste }] });
    await h.agent.converse(turn);
    await drained(h.session, 1);
    const file = turn.messageFiles[0];
    expect(file).toBeDefined();
    expect(h.session.prompts.join("\n")).toContain(
      `Explain these keys.\n\n${paste}\n[truncated 0 more characters; full text: ${file?.path}]`,
    );
    expect(readFileSync(file?.path ?? "", "utf8")).toBe(paste);
    expect(file?.name).toBe("pasted-text.txt");
  });

  it("keeps the preview and pointer for a paste over the send limit", async () => {
    const h = setup();
    initOverflowDir(scratchDir("over-limit-paste-"));
    const document = readFileSync("docs/composer.md", "utf8");
    expect(document.length).toBeGreaterThan(CONVERSE_TEXT_MAX_CHARS);
    const turn = prepareComposerTurn({ text: "Explain these keys.", files: [{ text: document }] });
    await h.agent.converse(turn);
    await drained(h.session, 1);
    const file = turn.messageFiles[0];
    const sent = h.session.prompts.join("\n");
    expect(sent).toContain(
      `${document.slice(0, 2000).trimEnd()}\n[truncated ${document.length - 2000} more characters; full text: ${file?.path}]`,
    );
    expect(sent).not.toContain(document.slice(2000, 2300));
    expect(readFileSync(file?.path ?? "", "utf8")).toBe(document);
  });

  it.each([0, 1])(
    "counts typed text and all pastes together at the boundary plus %i",
    async (over) => {
      const h = setup();
      initOverflowDir(scratchDir("combined-pastes-"));
      const typed = readFileSync("docs/keyboard.md", "utf8").slice(
        0,
        CONVERSE_TEXT_MAX_CHARS - paste.length * 2 + over,
      );
      const turn = prepareComposerTurn({ text: typed, files: [{ text: paste }, { text: paste }] });
      await h.agent.converse(turn);
      await drained(h.session, 1);
      const sent = h.session.prompts.join("\n");
      for (const file of turn.messageFiles) {
        expect(sent).toContain(
          over
            ? `${paste.slice(0, 2000).trimEnd()}\n[truncated 1000 more characters; full text: ${file.path}]`
            : `${paste}\n[truncated 0 more characters; full text: ${file.path}]`,
        );
        expect(readFileSync(file.path, "utf8")).toBe(paste);
      }
      expect(turn.messageFiles).toHaveLength(2);
    },
  );

  it("keeps a card reply's paste preview even when the first mate answers the card", async () => {
    const h = setup();
    initOverflowDir(scratchDir("reply-paste-preview-"));
    const cardId = h.supervisor.addFirstmateCard({
      title: "Key reference",
      body: "<p>The composer keeps the platform's editing keys.</p>",
      actions: [],
    });
    const thread = h.supervisor.cardActions.replyToCard(
      cardId,
      "Explain these keys.",
      undefined,
      undefined,
      undefined,
      [{ text: paste }],
    );
    await drained(h.session, 1);
    const text = thread.messages.at(-1)?.text ?? "";
    const path = /full text: (.+)\]$/.exec(text)?.[1] ?? "";
    expect(text).toBe(
      `Explain these keys.\n\n${paste.slice(0, 2000).trimEnd()}\n[truncated 1000 more characters; full text: ${path}]`,
    );
    expect(h.session.prompts.join("\n")).toContain(text);
    expect(readFileSync(path, "utf8")).toBe(paste);
  });
});
