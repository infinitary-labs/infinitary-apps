import { closingLinksOf } from "@shared/closingLinks";
import { FRAME_BRIDGE_VERSION, frameMessageSchema } from "@shared/plugins/bridge";
import { DomUtils, parseDocument } from "htmlparser2";
import { describe, expect, it } from "vitest";
import { closingNoteFrameCases } from "../../../tests/helpers/closingNoteFrameFixture";

const { findAll, textContent } = DomUtils;

import { closingSentenceBody } from "./closingLinks";

// The approved closing-note plan: only a whole, unique, explicitly declared safe page links.
describe("closing note references", () => {
  it("emits the exact scoped markup used by the desktop and phone frame checks", () => {
    for (const sample of Object.values(closingNoteFrameCases)) {
      expect(closingSentenceBody(sample.sentence, sample.links)).toBe(sample.body);
    }
  });
  it("preserves text and links only uniquely declared safe labels across bounded cases", () => {
    const sentence = "Read issue #491 & issue #492.";
    const page = "https://github.com/infinitary-labs/infinitary-apps/issues/491";
    const entries = [
      { label: "#491", url: page, link: true },
      { label: "#49", url: page, link: false },
      { label: "#492", url: "javascript:alert(1)", link: false },
      { label: "missing", url: page, link: false },
      { label: "issue #491", url: page, link: true },
    ];
    const cases = [
      [],
      ...entries.map((entry) => [entry]),
      ...entries.flatMap((a) => entries.map((b) => [a, b])),
    ];
    for (const links of cases) {
      const document = parseDocument(closingSentenceBody(sentence, links));
      const anchors = findAll(
        (node) => node.type === "tag" && node.name === "a",
        document.children,
      );
      expect(textContent(document)).toBe(sentence);
      const expected = links.filter(
        (entry, index) =>
          entry.link &&
          !links.some(
            (other, otherIndex) =>
              otherIndex !== index &&
              other.label !== "missing" &&
              other.label !== "#49" &&
              (other.label.includes(entry.label) || entry.label.includes(other.label)),
          ),
      );
      expect(anchors.map((anchor) => [textContent(anchor), anchor.attribs.href])).toEqual(
        expected.map((entry) => [entry.label, entry.url]),
      );
    }
  });
  it("leaves repeated labels plain and accepts a unique label at either edge", () => {
    const page = "https://github.com/infinitary-labs/infinitary-apps/issues/491";
    for (const [sentence, count] of [
      ["#491 was published", 1],
      ["Published #491", 1],
      ["#491 and #491", 0],
      ["Published #4910", 0],
    ] as const) {
      const document = parseDocument(closingSentenceBody(sentence, [{ label: "#491", url: page }]));
      expect(textContent(document)).toBe(sentence);
      expect(
        findAll((node) => node.type === "tag" && node.name === "a", document.children),
      ).toHaveLength(count);
    }
  });
  it("counts whole occurrences and lets ambiguous overlaps block another declaration", () => {
    const page = "https://github.com/infinitary-labs/infinitary-apps/issues/491";
    const otherPage = "https://github.com/infinitary-labs/infinitary-apps/issues/492";
    for (const [sentence, links, expected] of [
      ["Read #49 and #491", [{ label: "#49", url: page }], [["#49", page]]],
      ["Read 𝒜 and x𝒜", [{ label: "𝒜", url: page }], [["𝒜", page]]],
      [
        "Read issue #491 and #491",
        [
          { label: "issue #491", url: page },
          { label: "#491", url: page },
        ],
        [],
      ],
      [
        "Read #491 and #492",
        [
          { label: "#491", url: page },
          { label: "#492", url: otherPage },
        ],
        [
          ["#491", page],
          ["#492", otherPage],
        ],
      ],
      [
        "Read #491 and #492",
        [
          { label: "#492", url: otherPage },
          { label: "#491", url: page },
        ],
        [
          ["#491", page],
          ["#492", otherPage],
        ],
      ],
    ] as const) {
      const document = parseDocument(closingSentenceBody(sentence, [...links]));
      expect(textContent(document)).toBe(sentence);
      expect(
        findAll((node) => node.type === "tag" && node.name === "a", document.children).map(
          (anchor) => [textContent(anchor), anchor.attribs.href],
        ),
      ).toEqual(expected);
    }
  });
  it("leaves destinations the card frame's link message cannot carry plain", () => {
    const carries = (href: string) =>
      frameMessageSchema.safeParse({ fm: FRAME_BRIDGE_VERSION, type: "link", href }).success;
    const prefix = "https://example.com/";
    let allowed = prefix;
    while (carries(`${allowed}a`)) allowed += "a";
    const rejected = `${allowed}a`;
    expect(carries(allowed)).toBe(true);
    expect(carries(rejected)).toBe(false);
    const anchorsFor = (url: string) => {
      const doc = parseDocument(
        closingSentenceBody("Read the report.", [{ label: "report", url }]),
      );
      return findAll((node) => node.type === "tag" && node.name === "a", doc.children);
    };
    expect(anchorsFor(allowed).map((anchor) => anchor.attribs.href)).toEqual([allowed]);
    expect(anchorsFor(rejected)).toHaveLength(0);
  });
  it("keeps a valid label plain when a malformed declaration conflicts with it", () => {
    const sentence = "Read issue #491.";
    const links = closingLinksOf([
      null,
      { label: "#491", url: 491 },
      { label: "#491", url: "https://github.com/infinitary-labs/infinitary-apps/issues/491" },
    ]);
    const document = parseDocument(closingSentenceBody(sentence, links));
    expect(textContent(document)).toBe(sentence);
    expect(
      findAll((node) => node.type === "tag" && node.name === "a", document.children),
    ).toHaveLength(0);
  });
  it("escapes text and link attributes without interpreting markup", () => {
    const sentence = 'Open <report> & "issue #491".';
    const document = parseDocument(
      closingSentenceBody(sentence, [{ label: "#491", url: 'https://example.com/?a=1&b="x"' }]),
    );
    expect(textContent(document)).toBe(sentence);
    expect(
      findAll((node) => node.type === "tag" && node.name === "report", document.children),
    ).toHaveLength(0);
    const anchors = findAll((node) => node.type === "tag" && node.name === "a", document.children);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.attribs.href).toBe('https://example.com/?a=1&b="x"');
  });
});
