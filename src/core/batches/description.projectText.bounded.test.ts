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

  // Intent: review feedback on batch descriptions: a batch whose plain head and stories fit
  // within the host's description limit must not move a story to a comment just to keep
  // project templates.
  it("never moves a story to a comment when the stories fit without the project templates", () => {
    const GITHUB = {
      description: presentationBodyLimit("github.com"),
      comment: presentationCommentLimit("github.com"),
    };
    const longStory = (index: number) =>
      `## Why\n${"The meter reads 12.5 V. ".repeat(1_300)}${index}`;
    const template = (index: number) =>
      `Closes #${100 + index}\n\n## Checklist\n${`- [x] Check ${index} passes.\n`.repeat(120)}`;
    const plainEntries = [1, 2].map((index) => ({
      title: `fix: change ${index}`,
      region: longStory(index),
    }));
    const baseline = batchDescription(plainEntries, GITHUB);
    expect(baseline.comments).toEqual([]);
    expect(Array.from(baseline.body).length).toBeLessThanOrEqual(GITHUB.description);

    const withTemplates = plainEntries.map((entry, index) => ({
      ...entry,
      projectText: template(index + 1),
    }));
    const result = batchDescription(withTemplates, GITHUB);
    expect(result.comments).toEqual([]);
    expect(result.unplaced).toEqual([]);
    expect(result.tooLong).toEqual([]);
    expect(Array.from(result.body).length).toBeLessThanOrEqual(GITHUB.description);
    expect(result.body.startsWith("Closes #101\nCloses #102\n\n")).toBe(true);
    expect(result.body).not.toContain("## Checklist");
    for (const entry of plainEntries) expect(result.body).toContain(entry.region);
  });
});

// Intent: review feedback on batch descriptions: issue references from every change belong above
// the opening sentence, and shared checklist items collapse to one line (ticked if any change
// ticked it, keeping distinct reasons), without falsely hoisting or merging unrelated lines.
describe("issue references and checklist merging in a batch of several", () => {
  it("hoists issue references above the opening sentence, deduplicated, and leaves fenced or key-value lines in place", () => {
    const { body } = batchDescription(
      [
        {
          title: "fix: first",
          projectText: [
            "Closes #101",
            "Data script: Part of DEVOPS-5",
            "```",
            "Closes #999",
            "```",
          ].join("\n"),
        },
        {
          title: "fix: second",
          projectText: "Closes #101  \nRefs #102: follow-up\nConfig: none",
        },
      ],
      ROOM,
    );
    expect(body.startsWith("Closes #101\nRefs #102: follow-up\n\n")).toBe(true);
    expect(body).toContain("Data script: Part of DEVOPS-5\n```\nCloses #999\n```\n\nConfig: none");
    expect(body.split("\n").filter((line) => line.trim() === "Closes #101")).toHaveLength(1);
  });

  it("collapses matching checklist items to one line and keeps distinct items separate", () => {
    const { body } = batchDescription(
      [
        {
          title: "fix: first",
          projectText: [
            "## Checklist",
            "- [x] Tests added.",
            "- [ ] Docs updated. Not applicable: internal.",
            "- [ ] Changelog updated. Not applicable: refactor.",
            "- [x] Tests: unit tests pass",
            "- [x] Tests: e2e tests pass",
          ].join("\n"),
        },
        {
          title: "fix: second",
          projectText: [
            "## Checklist",
            "- [ ] Tests added.",
            "- [x] Docs updated.",
            "- [ ] Changelog updated. Not applicable: test only.",
            "- [x] Tests: unit tests pass",
            "- [ ] Tests: e2e tests pass",
          ].join("\n"),
        },
      ],
      ROOM,
    );
    expect(body).toContain(
      [
        "## Checklist",
        "- [x] Tests added.",
        "- [x] Docs updated. Not applicable: internal.",
        "- [ ] Changelog updated. Not applicable: refactor; Not applicable: test only.",
        "- [x] Tests: unit tests pass",
        "- [x] Tests: e2e tests pass",
      ].join("\n"),
    );
    expect(body.split("\n").filter((line) => line.includes("Docs updated."))).toHaveLength(1);
    expect(body.split("\n").filter((line) => line.includes("Changelog updated."))).toHaveLength(1);
  });

  it("keeps distinct checklist items within the same change separate and merges when one adds a reason", () => {
    const { body } = batchDescription(
      [
        {
          title: "fix: first",
          projectText: "- [x] Tests pass\n- [ ] Tests pass on Windows",
        },
        {
          title: "fix: second",
          projectText: "- [ ] Tests pass. Not applicable: docs only.\n- [x] Tests pass on Windows",
        },
      ],
      ROOM,
    );
    expect(body).toContain(
      "- [x] Tests pass Not applicable: docs only.\n- [x] Tests pass on Windows",
    );
    expect(body.split("\n").filter((line) => line.startsWith("- ["))).toHaveLength(2);
  });

  it("keeps fenced code blocks intact across changes and does not hoist compound words or prose", () => {
    const { body } = batchDescription(
      [
        {
          title: "fix: first",
          projectText: [
            "Refactored-1",
            "Part of phase-2 rollout",
            "Fixes non-0 exit code",
            "Fixes UTF-8 encoding",
            "```ts",
            "## Summary",
            "const a = 1;",
            "```",
          ].join("\n"),
        },
        {
          title: "fix: second",
          projectText: ["## Summary", "```js", "const b = 2;", "```"].join("\n"),
        },
      ],
      ROOM,
    );
    expect(body.startsWith("This pull request carries 2")).toBe(true);
    expect(body).toContain(
      "Refactored-1\nPart of phase-2 rollout\nFixes non-0 exit code\nFixes UTF-8 encoding",
    );
    expect(body).toContain(
      "```ts\n## Summary\nconst a = 1;\n```\n\n## Summary\n```js\nconst b = 2;\n```",
    );
  });

  it("splits two-sentence or parenthetical checklist labels at the rightmost delimiter and preserves notes on re-base", () => {
    const { body } = batchDescription(
      [
        {
          title: "fix: first",
          projectText: [
            "- [ ] Tests pass. Docs (public) updated. Not applicable: a.",
            "- [ ] Checks (unit) pass (N/A: a)",
            "- [ ] Release note: Not applicable: a.",
          ].join("\n"),
        },
        {
          title: "fix: second",
          projectText: [
            "- [ ] Tests pass. Docs (public) updated. Not applicable: b.",
            "- [ ] Checks (unit) pass (N/A: b)",
            "- [ ] Release note: Not applicable: b.",
          ].join("\n"),
        },
        {
          title: "fix: third",
          projectText: "- [x] Release note:",
        },
      ],
      ROOM,
    );
    expect(body).toContain(
      "- [ ] Tests pass. Docs (public) updated. Not applicable: a; Not applicable: b.",
    );
    expect(body).toContain("- [ ] Checks (unit) pass (N/A: a) (N/A: b)");
    expect(body).toContain("- [x] Release note: Not applicable: a; Not applicable: b.");
  });

  // Bounded check over issue references, checklist items (ticked and unticked with note),
  // plain lines, and blanks across every pair of changes up to 2 lines each (43 * 43 = 1,849 cases).
  it("holds the issue-reference-first and one-checklist-line rules across every bounded pair", () => {
    const MIXED = [
      "Closes #12",
      "Refs #15: note",
      "- [x] Docs.",
      "- [ ] Docs. N/A: a.",
      "Config: none",
      "",
    ] as const;
    const allTexts: (string | undefined)[] = [undefined];
    for (const a of MIXED) {
      allTexts.push(a);
      for (const b of MIXED) allTexts.push(`${a}\n${b}`);
    }
    expect(allTexts).toHaveLength(43);
    for (const first of allTexts) {
      for (const second of allTexts) {
        const pair = [first, second];
        const entries = pair.map((projectText, index) => ({
          title: `fix: change ${index + 1}`,
          ...(projectText === undefined ? {} : { projectText }),
        }));
        const { body } = batchDescription(entries, ROOM);
        const head = `${BATCH_DESCRIPTION_WORDS.opening(2)}\n\n${batchList(entries)}`;
        const headAt = body.indexOf(head);
        expect(headAt, JSON.stringify(pair)).toBeGreaterThanOrEqual(0);

        const rawLines = pair.flatMap((text) => (text ?? "").split("\n"));
        const expectedRefs = [
          ...new Set(rawLines.filter((l) => l === "Closes #12" || l === "Refs #15: note")),
        ];
        const beforeHead = body.slice(0, headAt);
        expect(beforeHead, JSON.stringify(pair)).toBe(
          expectedRefs.length ? `${expectedRefs.join("\n")}\n\n` : "",
        );

        const afterHead = body.slice(headAt + head.length);
        const afterLines = afterHead ? afterHead.slice(2).split("\n") : [];
        const docLines = afterLines.filter((line) => line.includes("Docs."));
        const hasTicked = rawLines.includes("- [x] Docs.");
        const hasUnticked = rawLines.includes("- [ ] Docs. N/A: a.");
        // A single change keeps its own repeated lines as written; across changes, matching items merge to one.
        const docsIn = (text: string | undefined) =>
          (text ?? "").split("\n").filter((line) => line.includes("Docs.")).length;
        if (!hasTicked && !hasUnticked) {
          expect(docLines, JSON.stringify(pair)).toHaveLength(0);
        } else if (docsIn(first) <= 1 && docsIn(second) <= 1) {
          expect(docLines, JSON.stringify(pair)).toHaveLength(1);
          const expectedBox = hasTicked ? "- [x] Docs." : "- [ ] Docs.";
          expect(docLines[0]?.startsWith(expectedBox), JSON.stringify(pair)).toBe(true);
          expect(docLines[0]?.includes("N/A: a."), JSON.stringify(pair)).toBe(hasUnticked);
        }
        const configIn = (text: string | undefined) =>
          (text ?? "").split("\n").filter((line) => line === "Config: none").length;
        expect(
          afterLines.filter((line) => line === "Config: none").length,
          JSON.stringify(pair),
        ).toBe(configIn(first) > 0 ? configIn(first) : configIn(second));
      }
    }
  });
});
