import { describe, expect, it } from "vitest";
import { pickFrom, seededRandom } from "../../tests/helpers/seededRandom";
import { findRuns, PrivateDetailFinder, RUN_PATTERNS } from "./privateDetails";

/**
 * A card may hold a long log with encoded text in it, a word of thousands of letters with no space. Read from every
 * place in such a word, a pattern takes time that grows with the square of the word's length, in a Share panel the
 * person waits on, so the finder goes on past a run it found nothing in.
 *
 * Formal verification, property test. The rule: reading a pattern run by run finds exactly what reading it from every
 * place finds. The texts are short words of the characters each pattern reads, so most hold matches and near misses.
 */

describe("a pattern read run by run", () => {
  const SEED = 18665;
  const CASES = 4000;
  const next = seededRandom(SEED);
  const PIECES = [
    ..."aZ1é東_-.:@%+~/ ",
    "ab",
    "f0",
    "fe80",
    "::",
    "..",
    ".local",
    ".lan",
    ".home.arpa",
    ".internal",
    "@a.io",
    "x.com",
    "\\n",
    "\\u001b[90m",
    "\x1b[1m",
  ];

  it.each(Object.entries(RUN_PATTERNS))(
    `finds what %s finds read from every place, seed ${SEED}`,
    (_, runs) => {
      const everyPlace = new RegExp(runs.pattern.source, "gu");
      for (let round = 0; round < CASES; round++) {
        const alphabet = Array.from({ length: 2 + Math.floor(next() * 5) }, () =>
          pickFrom(next, PIECES),
        );
        let text = "";
        const length = Math.floor(next() * 80);
        while (text.length < length) text += pickFrom(next, alphabet);
        const plain = Array.from(text.matchAll(everyPlace), (match) => ({
          kind: "found",
          start: match.index,
          end: match.index + match[0].length,
        }));
        expect(findRuns(text, "found", runs), JSON.stringify(text)).toEqual(plain);
      }
    },
  );
});

describe("a 200,000-character text", () => {
  const finder = new PrivateDetailFinder(["Studio Mac"]);
  const next = seededRandom(200_000);
  const LENGTH = 200_000;
  const repeat = (piece: () => string, length = LENGTH) => {
    let text = "";
    while (text.length < length) text += piece();
    return text.slice(0, length);
  };
  const letters = (alphabet: string, length: number) =>
    repeat(() => pickFrom(next, [...alphabet]), length);
  const word = () => letters("abcdef", 2 + Math.floor(next() * 6));
  const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const SHAPES: Record<string, string> = {
    "encoded text": letters(BASE64, LENGTH),
    "a log with encoded text": repeat(
      () => `\\"**/${word()}-${word()}.test.ts\\",\\"${letters(BASE64, 14_000)}\\",`,
    ),
    "hyphenated names": repeat(() => `${word()}-`),
    "dotted names": repeat(() => `${word()}.`),
    "words of two scripts": repeat(() => pickFrom(next, ["東京", "f0", "12", "ab"])),
    "hex groups": repeat(() => `${letters("0123456789abcdef", 2)}:`),
  };

  it.each(Object.entries(SHAPES))(
    "of %s is read within a second, the details after it found",
    (_, shape) => {
      const text = `${shape} sam@example.com, nas.lan and fe80::1`;
      const started = performance.now();
      const found = finder.find(text);
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(found.slice(-3).map(({ kind, text }) => [kind, text])).toEqual([
        ["email", "sam@example.com"],
        ["address", "nas.lan"],
        ["address", "fe80::1"],
      ]);
    },
  );
});
