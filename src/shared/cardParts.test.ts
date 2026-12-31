import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BODY_PART_START, NOTE_KEY_MAX } from "./cardNotes";
import { cardPictureUrl } from "./cardPictures";

const parseCount = vi.hoisted(() => ({ value: 0 }));

vi.mock("htmlparser2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("htmlparser2")>();
  return {
    ...actual,
    parseDocument: (...args: Parameters<typeof actual.parseDocument>) => {
      parseCount.value += 1;
      return actual.parseDocument(...args);
    },
  };
});

// INA-6 part fix-card-html-parsing: cut redundant synchronous card HTML parses
// and bound container-block key serialization to NOTE_KEY_MAX.
describe("cardParts parse avoidance, caching, and NOTE_KEY_MAX bounding (INA-6)", () => {
  let cardBodyMarkup: typeof import("./cardBodyMarkup")["cardBodyMarkup"];
  let cardMarkupParts: typeof import("./cardParts")["cardMarkupParts"];
  let cardNavigationParts: typeof import("./cardParts")["cardNavigationParts"];
  let cardNoteParts: typeof import("./cardParts")["cardNoteParts"];
  let cardParts: typeof import("./cardParts")["cardParts"];
  let cardWordParts: typeof import("./cardParts")["cardWordParts"];
  let cardWindowLength: typeof import("./cardSize")["cardWindowLength"];

  beforeAll(async () => {
    vi.resetModules();
    ({ cardBodyMarkup } = await import("./cardBodyMarkup"));
    ({ cardMarkupParts, cardNavigationParts, cardNoteParts, cardParts, cardWordParts } =
      await import("./cardParts"));
    ({ cardWindowLength } = await import("./cardSize"));
  });

  beforeEach(() => {
    parseCount.value = 0;
  });

  it("parses a fresh card body once in cardBodyMarkup and cardWindowLength", () => {
    const body =
      "<h2>Summary</h2><div class='row'>Inline label <span>value</span><p>Details here.</p></div>";
    parseCount.value = 0;
    const first = cardBodyMarkup(body);
    expect(parseCount.value).toBe(1);
    expect(first.html).toContain('data-inf-target="');
    expect(first.html).toContain('data-inf-words="');

    // A repeat markup call and cardWindowLength on the same body reuse cached parts.
    parseCount.value = 0;
    const second = cardBodyMarkup(body);
    expect(second).toEqual(first);
    expect(parseCount.value).toBe(0);

    const length = cardWindowLength(body);
    expect(length).toBeGreaterThan(first.html.length);
    expect(parseCount.value).toBe(0);
  });

  it("reuses cached parts on unchanged bodies without leaking mutations or mixing media digests", () => {
    const picA = cardPictureUrl(`task-${"a".repeat(32)}`, "png");
    const body = `<h2>Visual</h2><p>Caption</p><img src="${picA}" alt="chart">`;

    parseCount.value = 0;
    const first = cardNavigationParts(body);
    expect(parseCount.value).toBe(1);

    // Mutating the returned array must not corrupt subsequent reads.
    const originalLength = first.length;
    first.pop();
    const second = cardNavigationParts(body);
    expect(second).toHaveLength(originalLength);
    expect(parseCount.value).toBe(1);

    // Distinct media digest maps on the same body do not collide in the cache.
    const mediaOne = new Map([[picA, "1".repeat(64)]]);
    const mediaTwo = new Map([[picA, "2".repeat(64)]]);
    const withOne = cardNavigationParts(body, mediaOne);
    const withTwo = cardNavigationParts(body, mediaTwo);
    expect(withOne.at(-1)?.key).toContain("1".repeat(64));
    expect(withTwo.at(-1)?.key).toContain("2".repeat(64));
    expect(parseCount.value).toBe(3);

    // Repeating with the same media digest map reuses the cached entry.
    expect(cardNavigationParts(body, new Map([[picA, "1".repeat(64)]]))).toEqual(withOne);
    expect(parseCount.value).toBe(3);

    // cardParts also caches and isolates mutations.
    parseCount.value = 0;
    const plain = cardParts(body);
    expect(parseCount.value).toBe(1);
    const plainCount = plain.length;
    plain.length = 0;
    expect(cardParts(body)).toHaveLength(plainCount);
    expect(parseCount.value).toBe(1);
  });

  it("enforces the exact NOTE_KEY_MAX boundary on container word blocks without dropping inner blocks", () => {
    // <div> + text + </div> = 11 wrapper characters.
    const exactText = "a".repeat(NOTE_KEY_MAX - "<div></div>".length);
    const exactBody = `<div>${exactText}</div>`;
    const exactBlocks = cardWordParts(exactBody);
    expect(exactBlocks).toHaveLength(1);
    expect(exactBlocks[0]?.key.length).toBe(NOTE_KEY_MAX);
    expect(cardMarkupParts(exactBody).blocks).toEqual(exactBlocks);

    // One character over NOTE_KEY_MAX excludes the outer container while keeping inner small blocks.
    const inner = "<div>Inner label</div>";
    const overBody = `<div>Outer lead ${"b".repeat(NOTE_KEY_MAX)}${inner}<p>Part copy</p></div>`;
    const overBlocks = cardWordParts(overBody);
    expect(overBlocks).toHaveLength(1);
    expect(overBlocks[0]?.start).toBe(overBody.indexOf(inner));
    expect(overBlocks[0]?.key).toBe("<div>Inner label</div>");

    const noteParts = cardNoteParts(overBody);
    const bodyPart = noteParts.at(-1);
    expect(bodyPart?.start).toBe(BODY_PART_START);
    expect(bodyPart?.key.length).toBe(NOTE_KEY_MAX);
    expect(noteParts.some((p) => p.start === overBody.indexOf("<p>Part copy"))).toBe(true);
    expect(noteParts.some((p) => p.start === overBody.indexOf(inner))).toBe(true);
  });
});
