import { describe, expect, it } from "vitest";
import { localPathCandidates, splitLocalPaths } from "./localPaths";

// The ask: a folder a card names, such as where a crewmate saved its
// pictures, can be clicked to show it in the file browser. Its words are a
// card's own.
const EVIDENCE = "/Users/sam/Library/Application Support/infinitary/reports/pictures";

describe("localPathCandidates", () => {
  it("offers a path with a space in a folder name at each place it may end", () => {
    expect(localPathCandidates(`Pictures are in ${EVIDENCE}, as before.`)).toEqual([
      "/Users/sam/Library/Application",
      EVIDENCE,
      `${EVIDENCE}, as`,
      `${EVIDENCE}, as before`,
    ]);
  });

  it("reads home-relative, Windows and bracketed paths, without their closing punctuation", () => {
    expect(
      localPathCandidates("Saved to ~/Downloads/report.pdf (see C:\\Users\\sam\\notes.txt)."),
    ).toEqual([
      "~/Downloads/report.pdf",
      "~/Downloads/report.pdf (see",
      "~/Downloads/report.pdf (see C:\\Users\\sam\\notes.txt)",
      "C:\\Users\\sam\\notes.txt",
    ]);
  });

  it("offers nothing from an address, a word pair or a lone slash", () => {
    expect(localPathCandidates("Open https://example.com/a/b and/or pick / now")).toEqual([]);
  });
});

describe("splitLocalPaths", () => {
  it("splits at the longest known path, only where it starts and ends as a path in words", () => {
    const report = `${EVIDENCE}/report.pdf`;
    expect(
      splitLocalPaths(`Read ${report}, then ${EVIDENCE}-old and "${EVIDENCE}".`, [
        EVIDENCE,
        report,
      ]),
    ).toEqual([
      { type: "text", value: "Read " },
      { type: "path", value: report },
      { type: "text", value: `, then ${EVIDENCE}-old and "` },
      { type: "path", value: EVIDENCE },
      { type: "text", value: '".' },
    ]);
  });

  it("keeps the words whole when no path is known", () => {
    expect(splitLocalPaths(`In ${EVIDENCE}`, [])).toEqual([
      { type: "text", value: `In ${EVIDENCE}` },
    ]);
  });
});
