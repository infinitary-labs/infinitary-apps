import { afterEach, describe, expect, it } from "vitest";
import { setCurrentLanguage } from "./i18n/current.ts";
import { isPseudoLanguage } from "./i18n/languages.ts";
import { CATALOG_LANGUAGES } from "./i18n/messages.generated.ts";
import { wordSaid } from "./i18n/said.ts";
import { type LeftoversReport, leftoversLine, leftoversPartsSaid } from "./leftoverPrograms.ts";

// Issue #3422: a closed task's own Linux group held hundreds of programs, and
// the timeline line has to say how many ended and how many did not, and stay a line.
const SURVIVORS = [
  { pid: 5001, name: "dd", outcome: "survived", started: "linux:812345", count: 1 },
  { pid: 5002, name: "dd", outcome: "survived", started: "linux:812346", count: 1 },
] as const;
const REPORT: LeftoversReport = {
  stops: [],
  holders: "checked",
  programs: [
    { pid: 4001, name: "esbuild", outcome: "ended", count: 12 },
    { pid: 4100, name: "node", outcome: "ended", count: 480 },
    { pid: 4200, name: "bash", outcome: "killed", count: 3 },
    { pid: 4300, name: "sleep", outcome: "ended", count: 205 },
    { pid: 4400, name: "node", outcome: "killed", count: 1 },
    ...SURVIVORS,
  ],
};
const LANGUAGES = CATALOG_LANGUAGES.filter((tag) => !isPseudoLanguage(tag));

afterEach(() => setCurrentLanguage("en"));

describe("the line for what a close found in a task's own group", () => {
  it("counts what ended and what still runs, with the most frequent names", () => {
    expect(leftoversLine(REPORT)).toBe(
      "Leftovers at close: 701 programs it started ended (node, sleep, esbuild, …); 2 programs it started are still running (dd).",
    );
    expect(leftoversLine({ ...REPORT, programs: [SURVIVORS[0]] })).toBe(
      "Leftovers at close: 1 program it started is still running (dd).",
    );
  });

  it("covers the app's 14 languages", () => expect(LANGUAGES).toHaveLength(14));

  it.each(LANGUAGES)("stays short and says both counts in %s", (tag) => {
    const parts = leftoversPartsSaid(REPORT);
    setCurrentLanguage(tag);
    const [ended = "", survived = "", ...more] = parts.map((part) => wordSaid(part));
    expect(more).toEqual([]);
    expect(ended).toContain("701");
    expect(ended).toContain("node, sleep, esbuild, …");
    // Arabic's own form for two says the number as a word.
    if (tag !== "ar") expect(survived).toContain("2");
    expect(survived).toContain("dd");
    expect(survived).not.toBe(ended);
    expect(`${ended}${survived}`.length).toBeLessThan(200);
  });

  it("keeps a program found by its folder a part of its own", () => {
    const holder = { pid: 6001, name: "vite", outcome: "ended" } as const;
    expect(leftoversLine({ ...REPORT, programs: [holder, SURVIVORS[0]] })).toBe(
      "Leftovers at close: vite (6001) ended; 1 program it started is still running (dd).",
    );
  });
});
