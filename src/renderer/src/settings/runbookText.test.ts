import { describe, expect, it } from "vitest";
import { runbookBlocks, runbookRuns } from "./runbookText";

describe("runbookBlocks", () => {
  it("reads headings, paragraphs, lists and code in order", () => {
    const blocks = runbookBlocks(
      [
        "# Delivery",
        "",
        "Ship small",
        "changes first.",
        "",
        "- one",
        "- two",
        "  wrapped",
        "",
        "1. first",
        "2. second",
        "",
        "```ts",
        "const a = 1;",
        "",
        "const b = 2;",
        "```",
        "#### Deep",
      ].join("\n"),
    );
    expect(blocks).toEqual([
      { kind: "heading", level: 1, text: "Delivery" },
      { kind: "paragraph", text: "Ship small changes first." },
      { kind: "list", ordered: false, items: ["one", "two wrapped"] },
      { kind: "list", ordered: true, items: ["first", "second"] },
      { kind: "code", text: "const a = 1;\n\nconst b = 2;" },
      { kind: "heading", level: 3, text: "Deep" },
    ]);
  });

  it("keeps markup as words and an unclosed fence as code to the end", () => {
    expect(runbookBlocks("<script>alert(1)</script>\n```\nrest")).toEqual([
      { kind: "paragraph", text: "<script>alert(1)</script>" },
      { kind: "code", text: "rest" },
    ]);
  });

  it("answers no blocks for no text", () => {
    expect(runbookBlocks("")).toEqual([]);
  });
});

describe("runbookRuns", () => {
  it("splits code and bold runs from plain words", () => {
    expect(runbookRuns("use `pnpm check` and **never** skip")).toEqual([
      { text: "use " },
      { text: "pnpm check", style: "code" },
      { text: " and " },
      { text: "never", style: "bold" },
      { text: " skip" },
    ]);
  });
});
