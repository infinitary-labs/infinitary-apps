import { describe, expect, it } from "vitest";
import { keptDirectionSaid } from "./correctionWords";
import { inLanguage } from "./i18n/current";
import { englishOf, wordSaid } from "./i18n/said";

// Issue #1480 and docs/i18n.md, "Saved facts": the task record's Kept line
// for a whole project's direction saves its reach as parts, names as they
// are, so a reader in another language words the whole project and the
// repositories it leaves out in its own language.
describe("the kept line saved for a whole project's direction", () => {
  const fact = keptDirectionSaid(
    { kind: "project", name: "harbor", whole: true, except: ["website", "tide"] },
    "Never merge on your own.",
  );

  it("reads in English as the card said it", () => {
    expect(englishOf(fact)).toBe(
      "Kept for harbor (whole project), except website and tide: Never merge on your own.",
    );
  });

  it("reads in the reader's language", () => {
    expect(inLanguage("de", () => wordSaid(fact))).toBe(
      "Für harbor (ganzes Projekt), außer website und tide, behalten: Never merge on your own.",
    );
  });
});
