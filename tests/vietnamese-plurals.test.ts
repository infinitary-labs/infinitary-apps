import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogFile, compileCatalogs, readCatalogs } from "../scripts/generate-messages";

describe("Vietnamese catalog plural forms", () => {
  afterEach(() => vi.restoreAllMocks());

  it("accepts only the single form used for every count, across all plural-category subsets", () => {
    const resolvedOptions = Intl.PluralRules.prototype.resolvedOptions;
    vi.spyOn(Intl.PluralRules.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.PluralRules,
    ) {
      const options = resolvedOptions.call(this);
      return options.locale === "vi" ? { ...options, pluralCategories: ["one", "other"] } : options;
    });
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
      const messageProblems = problems.filter((problem) =>
        problem.startsWith(`${catalogFile("vi", "composerLines")}: composerLines:`),
      );
      expect(messageProblems.length === 0, `plural forms: ${Object.keys(forms).join(", ")}`).toBe(
        Object.keys(forms).join(",") === "other",
      );
    }
  });
});
