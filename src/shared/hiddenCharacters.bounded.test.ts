import { expect, it } from "vitest";
import { markHidden } from "./hiddenCharacters";

// The rule (docs/card-authoring.md, "Reading a change's lines"): in a change's lines no character
// reorders the words around it or stays unseen: each is shown as a mark naming it. Every other
// character, and a whole emoji, is shown as it is.

/** Characters that reorder or draw nothing, written out by hand from the Unicode tables. */
const UNSEEN: readonly (readonly [from: number, to: number])[] = [
  [0x00, 0x08], // controls before the tab
  [0x0a, 0x1f], // controls after it
  [0x7f, 0x9f], // delete and the second control block
  [0xad, 0xad], // soft hyphen
  [0x34f, 0x34f], // grapheme joiner
  [0x61c, 0x61c], // Arabic letter mark
  [0x115f, 0x1160], // Hangul fillers
  [0x180b, 0x180f], // Mongolian selectors
  [0x200b, 0x200f], // zero widths, left and right marks
  [0x2028, 0x202e], // line and paragraph ends, embeddings and overrides
  [0x2060, 0x206f], // joiners, isolates
  [0x2800, 0x2800], // blank braille
  [0x3164, 0x3164], // Hangul filler
  [0xd800, 0xdfff], // half a character
  [0xfe00, 0xfe0f], // variation selectors
  [0xfeff, 0xfeff], // byte order mark
  [0xffa0, 0xffa0], // halfwidth filler
  [0xfff9, 0xfffb], // annotation marks
  [0xe0000, 0xe0fff], // tags and more selectors
];
const unseen = (code: number) => UNSEEN.some(([from, to]) => code >= from && code <= to);
const named = (code: number) => `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`;

it("marks every character that reorders or hides, among all 1,114,112 code points", () => {
  const missed: string[] = [];
  let marks = 0;
  for (let code = 0; code <= 0x10ffff; code += 1) {
    const shown = markHidden(`a${String.fromCodePoint(code)}b`);
    const marked = shown === `a${named(code)}b`;
    if (marked) marks += 1;
    const asItIs = shown === `a${String.fromCodePoint(code)}b`;
    if (unseen(code) ? !marked : !marked && !asItIs) missed.push(named(code));
  }
  expect(missed).toEqual([]);
  // Only a few more are marked than the list names, never whole alphabets.
  expect(marks).toBeLessThan(10_000);
});

it("marks each one beside an emoji and beside another hidden one too", () => {
  const all = UNSEEN.flatMap(([from, to]) => [from, to]);
  const inOneEmoji = (code: number) => code === 0x200d || code === 0xfe0f;
  for (const one of all)
    for (const two of all) {
      const text = `${String.fromCodePoint(one)}a${String.fromCodePoint(one, two)}😀${String.fromCodePoint(two)}`;
      const shown = markHidden(text);
      // A high half and a low half beside each other are one real character.
      const left = [...shown].filter((each) => {
        const code = each.codePointAt(0) as number;
        return unseen(code) && !inOneEmoji(code);
      });
      expect(left, `${named(one)} ${named(two)}`).toEqual([]);
    }
});

it("leaves ordinary words, tabs and whole emoji as they are", () => {
  for (const text of ["\tconst total = 47;", "Größe 大小 حجم", "👩‍💻 ❤️ 👍🏽"])
    expect(markHidden(text)).toBe(text);
  expect(markHidden("admin\u202e \u2066// only\u2069")).toBe(
    "admin⟨U+202E⟩ ⟨U+2066⟩// only⟨U+2069⟩",
  );
});
