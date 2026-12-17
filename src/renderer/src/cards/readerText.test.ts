import { describe, expect, it } from "vitest";
import { sentencesOf, wordAt } from "./readerText";

/**
 * The reader's sentence order and word offsets (docs/read-aloud.md, piece 2).
 * Data: the words Find reads from a card with a heading, a paragraph of two
 * sentences, a list item with no full stop and a decimal number, the blocks
 * joined by the mark Find puts between them.
 */
const CARD = [
  "Add a keyboard command",
  "Every feature works from the keyboard. A new command joins the catalog at version 2.5 with one key!",
  "Step one: name the label",
].join("\u0000");

describe("sentencesOf", () => {
  it("splits a card's words into sentences in reading order, one block never running into the next", () => {
    const spoken = sentencesOf(CARD, "en").map(({ start, end }) => CARD.slice(start, end));
    expect(spoken).toEqual([
      "Add a keyboard command",
      "Every feature works from the keyboard.",
      "A new command joins the catalog at version 2.5 with one key!",
      "Step one: name the label",
    ]);
  });

  it("gives no sentence for words with no letter or number, or for no words at all", () => {
    expect(sentencesOf("", "en")).toEqual([]);
    expect(sentencesOf("—\u0000•\u0000", "en")).toEqual([]);
  });
});

describe("wordAt", () => {
  it("finds the word a speech boundary points into, and the next one from a space", () => {
    const sentence = "A new command joins";
    expect(wordAt(sentence, 0, "en")).toEqual({ start: 0, end: 1 });
    expect(wordAt(sentence, 4, "en")).toEqual({ start: 2, end: 5 });
    expect(wordAt(sentence, 5, "en")).toEqual({ start: 6, end: 13 });
    expect(wordAt(sentence, 19, "en")).toBeNull();
  });
});
