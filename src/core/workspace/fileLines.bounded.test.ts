import type * as ChangeLines from "@shared/changeLines";
import { expect, it, vi } from "vitest";
import { hunksOf, linesPage } from "./fileLines";

// The rule (docs/card-authoring.md, "Reading a change's lines"): the pages of a file, read in
// order, hold every line of its change once, in order, each at its own number in the file before
// the change and after it. Pages are made small here, so every way to cut a short file is tried.
vi.mock("@shared/changeLines", async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeLines>()),
  CHANGE_LINES_PAGE: 2,
  CHANGE_LINE_LENGTH: 4,
  CHANGE_PAGE_CHARACTERS: 6,
}));

const SIGNS = { same: " ", added: "+", deleted: "-" } as const;
type Kind = keyof typeof SIGNS;
type Line = { kind: Kind; long: boolean };
const LINES: readonly Line[] = (["same", "added", "deleted"] as const).flatMap((kind) => [
  { kind, long: false },
  { kind, long: true },
]);

/** Every list of `length` lines. */
function* lists(length: number): Generator<Line[]> {
  if (length === 0) yield [];
  else for (const rest of lists(length - 1)) for (const line of LINES) yield [...rest, line];
}

it("the pages of every file of up to 4 lines, in every split into hunks, hold each line once", () => {
  let cases = 0;
  for (let length = 1; length <= 4; length += 1)
    for (const lines of lists(length))
      for (let split = 0; split < 2 ** (length - 1); split += 1) {
        cases += 1;
        let before = 1;
        let after = 1;
        const wanted: unknown[] = [];
        const patch = ["diff --git a/f b/f", "--- a/f", "+++ b/f"];
        let rows: string[] = [];
        let start = { before, after };
        const close = () => {
          patch.push(
            `@@ -${start.before},${before - start.before} +${start.after},${after - start.after} @@ near`,
            ...rows,
          );
          rows = [];
        };
        lines.forEach(({ kind, long }, place) => {
          // A new hunk skips ten lines of the file.
          if (place > 0 && split & (1 << (place - 1))) {
            close();
            before += 10;
            after += 10;
            start = { before, after };
          }
          const text = `${place}${long ? "@@ -1 +1" : ""}`;
          rows.push(SIGNS[kind] + text);
          wanted.push({
            kind,
            text: text.slice(0, 4),
            left: long ? text.length - 4 : 0,
            before,
            after,
          });
          if (kind !== "added") before += 1;
          if (kind !== "deleted") after += 1;
        });
        close();

        const got: unknown[] = [];
        const hunks = hunksOf(`${patch.join("\n")}\n`);
        let pages = 0;
        for (let from: number | null = 0; from !== null; ) {
          const page = linesPage(hunks, from);
          for (const hunk of page.hunks) {
            let [b, a] = [hunk.before, hunk.after];
            for (const line of hunk.lines) {
              got.push({
                kind: line.kind,
                text: line.text,
                left: line.cut ?? 0,
                before: b,
                after: a,
              });
              if (line.kind !== "added") b += 1;
              if (line.kind !== "deleted") a += 1;
            }
          }
          from = page.next;
          pages += 1;
          if (pages > length) break;
        }
        // One comparison a case keeps the failing case's own words.
        if (JSON.stringify(got) !== JSON.stringify(wanted))
          expect({ patch, got }).toEqual({ patch, got: wanted });
        expect(pages).toBeGreaterThanOrEqual(Math.ceil(length / 2));
      }
  expect(cases).toBe([1, 2, 3, 4].reduce((sum, n) => sum + 6 ** n * 2 ** (n - 1), 0));
});
