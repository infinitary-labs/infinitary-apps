import { describe, expect, it } from "vitest";
import { compileCatalogs, readCatalogs } from "../scripts/generate-messages";

describe("Vietnamese catalog plural forms", () => {
  it("accepts only the single form used for every count, across all plural-category subsets", () => {
    const catalogs = readCatalogs();
    const english = JSON.parse(catalogs.en ?? "{}").composerLines;
    const vietnamese = JSON.parse(catalogs.vi ?? "{}").composerLines;
    const categories = ["zero", "one", "two", "few", "many", "other"] as const;
    for (let mask = 0; mask < 2 ** categories.length; mask++) {
      const forms = Object.fromEntries(
        categories
          .filter((_, index) => mask & (1 << index))
          .map((category) => [category, vietnamese.other]),
      );
      const { problems } = compileCatalogs({
        en: JSON.stringify({ composerLines: english }),
        vi: JSON.stringify({ composerLines: { plural: "count", ...forms } }),
      });
      expect(problems.length === 0, `plural forms: ${Object.keys(forms).join(", ")}`).toBe(
        Object.keys(forms).join(",") === "other",
      );
    }
  });
});
