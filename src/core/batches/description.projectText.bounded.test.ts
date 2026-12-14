import { describe, expect, it } from "vitest";
import { presentationBodyLimit, presentationCommentLimit } from "../forge";
import { BATCH_DESCRIPTION_WORDS, batchDescription, batchList } from "./description";

// Intent: a bug being fixed. A batch of two or more changes carries the words each change's own
// pull request carries around its story, such as a project's required description lines, with
// each such line exactly once, so a project check that fails on a missing or a repeated line
// passes without a hand edit. As one rule: in a batch of several's description, after the list
// of changes, each line of each change's text appears, in the changes' order, unless an earlier
// change's text holds the same line apart from trailing spaces; no other line appears, and blank
// lines only separate. Bounded check: every batch of two changes whose texts have up to three
// lines, and of three changes whose texts have up to two, drawn from the four lines below, with
// a change that has no text among them.

/** A required line, the same line with the trailing spaces a person may leave, another required line, a blank. */
const LINES = ["Data script: none", "Data script: none  ", "Config: none", ""] as const;

/** Every text of up to `most` lines from `LINES`, and a change with no text. */
function texts(most: number): (string | undefined)[] {
  let sequences: string[][] = [[]];
  const all: string[][] = [[]];
  for (let size = 1; size <= most; size += 1) {
    sequences = sequences.flatMap((sequence) => LINES.map((line) => [...sequence, line]));
    all.push(...sequences);
  }
  return [undefined, ...all.map((sequence) => sequence.join("\n"))];
}

function batches(): (string | undefined)[][] {
  const upToThree = texts(3);
  const upToTwo = texts(2);
  return [
    ...upToThree.flatMap((a) => upToThree.map((b) => [a, b])),
    ...upToTwo.flatMap((a) => upToTwo.flatMap((b) => upToTwo.map((c) => [a, b, c]))),
  ];
}

/** The lines the rule keeps, worked out from the rule alone: a line no earlier change's text holds. */
function expectedLines(batch: readonly (string | undefined)[]): string[] {
  const linesOf = (text: string | undefined) => (text ?? "").split("\n");
  return batch.flatMap((text, index) =>
    linesOf(text).filter(
      (line) =>
        line.trim() !== "" &&
        !batch
          .slice(0, index)
          .some((earlier) => linesOf(earlier).some((held) => held.trimEnd() === line.trimEnd())),
    ),
  );
}

const ROOM = { description: 1_000_000, comment: 0 };

describe("the words around a batch of several's stories", () => {
  it("carry each change's lines in order, a line an earlier change gave never again, and nothing else", () => {
    const cases = batches();
    expect(cases.length).toBe(86 * 86 + 22 * 22 * 22);
    for (const batch of cases) {
      const entries = batch.map((projectText, index) => ({
        title: `fix: change ${index + 1}`,
        ...(projectText === undefined ? {} : { projectText }),
      }));
      const { body } = batchDescription(entries, ROOM);
      const head = `${BATCH_DESCRIPTION_WORDS.opening(entries.length)}\n\n${batchList(entries)}`;
      expect(body.startsWith(head)).toBe(true);
      const after = body.slice(head.length);
      const expected = expectedLines(batch);
      if (expected.length === 0) {
        expect(after, JSON.stringify(batch)).toBe("");
        continue;
      }
      expect(after.startsWith("\n\n"), JSON.stringify(batch)).toBe(true);
      const carried = after.slice(2).split("\n");
      expect(
        carried.filter((line) => line.trim() !== ""),
        JSON.stringify(batch),
      ).toEqual(expected);
      expect(carried[0], JSON.stringify(batch)).not.toBe("");
      expect(carried.at(-1), JSON.stringify(batch)).not.toBe("");
      expect(
        carried.some((line, index) => line === "" && carried[index + 1] === ""),
        JSON.stringify(batch),
      ).toBe(false);
    }
  });

  it("carries a required line once when every change carries it once", () => {
    const required = "Data script: none\nConfig: none";
    const { body } = batchDescription(
      [
        { title: "fix: first", projectText: required },
        { title: "fix: second", projectText: required },
      ],
      ROOM,
    );
    expect(body.split("\n").filter((line) => line === "Data script: none")).toHaveLength(1);
    expect(body.split("\n").filter((line) => line === "Config: none")).toHaveLength(1);
  });
});

// Intent: docs/forge.md, "Batches of your own": a story that cannot be written never keeps the
// batch from opening, and neither do the changes' own words, which a story may carry up to
// 12,000 characters of (`changePresentationDraftSchema`'s projectText). Three changes with that
// much text each pass Bitbucket Cloud's description limit before any story.
describe("a batch of several whose changes' own words pass the host's description limit", () => {
  const BITBUCKET = {
    description: presentationBodyLimit("bitbucket.org"),
    comment: presentationCommentLimit("bitbucket.org"),
  };
  const story = (index: number) =>
    `## Why\n${"The meter's dial reads as it shows. ".repeat(40)}${index}`;

  it("leaves those words out, so the description fits and every story is still carried", () => {
    const entries = [1, 2, 3].map((index) => ({
      title: `fix: change ${index}`,
      region: story(index),
      projectText: `Checklist for change ${index}\n${`- [x] step ${index} `.repeat(1_000)}`.slice(
        0,
        12_000,
      ),
    }));
    const { body, comments, unplaced } = batchDescription(entries, BITBUCKET);
    expect(Array.from(body).length).toBeLessThanOrEqual(BITBUCKET.description);
    expect(body).toContain(batchList(entries));
    expect(body).not.toContain("Checklist for change");
    expect(unplaced).toEqual([]);
    const reading = [body, ...comments].join("\n");
    for (const entry of entries) expect(reading).toContain(entry.region);
  });

  it("keeps the words that fit while the stories past the limit follow in comments", () => {
    const entries = [1, 2, 3].map((index) => ({
      title: `fix: change ${index}`,
      region: story(index).repeat(20),
      projectText: "Data script: none\nConfig: none",
    }));
    const { body, comments } = batchDescription(entries, BITBUCKET);
    expect(comments.length).toBeGreaterThan(0);
    expect(body).toContain(`${batchList(entries)}\n\nData script: none\nConfig: none`);
  });
});
