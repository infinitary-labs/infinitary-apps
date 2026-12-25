import { PrivateDetailFinder } from "@shared/privateDetails";
import { describe, expect, it } from "vitest";
import { detailsIn, hideIn } from "./privateDetails";

/**
 * The ask: "In a shared card, a computer's name is hidden whether its apostrophe is written curly or straight." macOS
 * names a computer Sam’s MacBook Pro, and a card that said Sam's MacBook Pro kept a person's first name readable.
 *
 * Formal verification, bounded check. The rule: however the computer and the card each write a name's apostrophes, a
 * shared card hides the name whole, leaves the words around it readable, and shows it again as the card wrote it. Every
 * pair of writings runs, for a name with one apostrophe and a name with two, at every place below.
 */

const MARK = "•••••";
const APOSTROPHES = ["'", "’", "‘", "‛", "‚", "ʼ"];
/** A script writes a straight apostrophe inside its own quotes with a backslash before it. */
const IN_A_CARD = [...APOSTROPHES, "\\'"];
/** Two names, cut where their apostrophes go. */
const NAMES = [
  ["Sam", "s MacBook Pro"],
  ["Sam O", "Brien", "s Mac"],
];

/** Every way to write `parts` with one of `apostrophes` between each two. */
function writings([first = "", ...rest]: readonly string[], apostrophes: readonly string[]) {
  return rest.reduce(
    (written, part) =>
      written.flatMap((start) => apostrophes.map((apostrophe) => start + apostrophe + part)),
    [first],
  );
}

/** A name in a card's words, and the same words as the copy reads. */
const PLACES: readonly ((name: string) => { text: string; hidden: string })[] = [
  (name) => ({ text: name, hidden: MARK }),
  (name) => ({ text: `It runs on ${name}, as before.`, hidden: `It runs on ${MARK}, as before.` }),
  (name) => ({ text: `Read ${name}'s log.`, hidden: `Read ${MARK}'s log.` }),
  (name) => ({ text: `It’s ‘${name}’ now.`, hidden: `It’s ‘${MARK}’ now.` }),
  (name) => ({ text: `say('${name}');`, hidden: `say('${MARK}');` }),
  (name) => ({ text: `${name}\n${name}`, hidden: `${MARK}\n${MARK}` }),
  (name) => ({ text: `Open /Volumes/${name}.`, hidden: `Open ${MARK}.` }),
];

describe("a computer's name in a shared copy", () => {
  it("is hidden whole, and shown again as written, for every pair of apostrophes", () => {
    for (const parts of NAMES)
      for (const held of writings(parts, APOSTROPHES)) {
        const finder = new PrivateDetailFinder([held]);
        for (const name of writings(parts, IN_A_CARD))
          for (const place of PLACES) {
            const { text, hidden } = place(name);
            const said = `${JSON.stringify(text)}, the computer named ${held}`;
            expect(hideIn(finder, text, new Set(), []), said).toBe(hidden);
            const ids = detailsIn(finder, [text], new Set()).map(({ id }) => id);
            expect(hideIn(finder, text, new Set(ids), []), said).toBe(text);
          }
      }
  });

  it("stays apart from words that only resemble it, whichever apostrophe the computer writes", () => {
    for (const held of writings(["Sam", "s MacBook Pro"], APOSTROPHES)) {
      const finder = new PrivateDetailFinder([held]);
      for (const text of [
        "Sams MacBook Pro",
        "Sam s MacBook Pro",
        'Sam"s MacBook Pro',
        "Sam's MacBook Prose",
        "Osam's MacBook Pro",
        "Sam's MacBook Air",
      ])
        expect(hideIn(finder, text, new Set(), []), `the computer named ${held}`).toBe(text);
    }
  });
});
