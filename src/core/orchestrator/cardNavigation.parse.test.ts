import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

// INA-6 part fix-card-html-parsing: guard normalizedCardMarkup behind isPlayableBody
// and reuse parsed parts on unchanged bodies.
describe("revisionPlaces parse avoidance (INA-6)", () => {
  let revisionPlaces: typeof import("./cardNavigation")["revisionPlaces"];

  beforeAll(async () => {
    vi.resetModules();
    ({ revisionPlaces } = await import("./cardNavigation"));
  });

  beforeEach(() => {
    parseCount.value = 0;
  });

  it("skips normalizedCardMarkup for non-playable cards and unchanged playable bodies", () => {
    const nonPlayableA =
      "<h2>Checks</h2><div class='wrap'>Row label<p>First version.</p><p>Keep one.</p><p>Keep two.</p></div>";
    const nonPlayableB =
      "<h2>Checks</h2><div class='wrap'>Row label<p>Second version.</p><p>Keep one.</p><p>Keep two.</p></div>";

    parseCount.value = 0;
    const nonPlayableResult = revisionPlaces(
      { title: "Checks", body: nonPlayableA, actions: [] },
      { title: "Checks", body: nonPlayableB, actions: [] },
    );
    // Only two cardNavigationParts parses (one per body), never normalizedCardMarkup.
    expect(parseCount.value).toBe(2);
    expect(nonPlayableResult.places).toEqual([
      {
        kind: "area",
        label: "Checks",
        number: undefined,
        start: nonPlayableB.indexOf("<p>Second"),
      },
    ]);

    // A second revisionPlaces call on the same bodies (e.g. revisionLine after revisionLinks) does 0 parses.
    parseCount.value = 0;
    expect(
      revisionPlaces(
        { title: "Checks", body: nonPlayableA, actions: [] },
        { title: "Checks", body: nonPlayableB, actions: [] },
      ),
    ).toEqual(nonPlayableResult);
    expect(parseCount.value).toBe(0);

    // Title-only revision of a playable card skips normalizedCardMarkup too.
    const playable =
      "<h2>Demo</h2><p>Interactive preview.</p><script>window.__state = 'v1';</script>";
    parseCount.value = 0;
    const titleOnly = revisionPlaces(
      { title: "Old", body: playable, actions: [] },
      { title: "New", body: playable, actions: [] },
    );
    expect(parseCount.value).toBe(1);
    expect(titleOnly.places).toEqual([{ kind: "title" }]);

    // Script edit on a playable card still runs normalizedCardMarkup and reports preview.
    const playableEdited = playable.replace("'v1'", "'v2'");
    const scriptEdit = revisionPlaces(
      { title: "New", body: playable, actions: [] },
      { title: "New", body: playableEdited, actions: [] },
    );
    expect(scriptEdit.places).toEqual([{ kind: "preview" }]);
  });
});
