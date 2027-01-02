import type { PlacedSpec } from "@shared/work";
import { expect, it } from "vitest";
import { RUN_THERE_TOOLS } from "../pi/crewmateTaskTools";
import { withToolsNow } from "./placedSpecs";

/**
 * Real crewmate tool names: three the supervisor binds itself and the four
 * served on the work computer only where the instructions name them
 * (`RUN_THERE_TOOLS`): the routed search (docs/web-search.md), pictures
 * (docs/image-generation.md), videos (docs/video-generation.md) and guides
 * (`crewGuides.ts`).
 */
const RUN_THERE = Object.keys(RUN_THERE_TOOLS);
const NAMES = ["report", "note_progress", "file_followup", ...RUN_THERE];
const BESIDE = new Set(RUN_THERE);

const SUBSETS = Array.from({ length: 2 ** NAMES.length }, (_, mask) =>
  NAMES.filter((_, bit) => mask & (1 << bit)),
);

// INF-14677 and #3768: a reopen never drops a run-there tool (such as the
// picture tool or guide command) or adds one the instructions did not name,
// so no conversation loses its guide command or starts over for that alone.
// Bounded check over every pair of tool sets drawn from seven names, and no
// reading now: a conversation reopened there keeps exactly the run-there
// tools it opened with and takes every other tool from what its crewmate
// binds now.
it("keeps the run-there tools a conversation opened with and takes the rest from now", () => {
  let cases = 0;
  for (const opened of SUBSETS) {
    const spec = { tools: opened, instructions: "Draw the app icon." } as unknown as PlacedSpec;
    expect(withToolsNow(spec, undefined)).toBe(spec);
    cases += 1;
    for (const now of SUBSETS) {
      const { tools } = withToolsNow(spec, now);
      for (const name of NAMES) {
        const want = BESIDE.has(name) ? opened.includes(name) : now.includes(name);
        expect(
          tools.filter((tool) => tool === name),
          `${name} opened ${opened} now ${now}`,
        ).toHaveLength(want ? 1 : 0);
      }
      expect(tools.every((tool) => NAMES.includes(tool))).toBe(true);
      cases += 1;
    }
  }
  expect(cases).toBe(SUBSETS.length + SUBSETS.length * SUBSETS.length);
});
