import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { strayModules } from "../scripts/phone-card-modules";
import { phoneFile } from "./helpers/phoneFiles";

/**
 * The phone apps' card and panel hosts, and the catalog file each page loads before them, are bundled for a web view
 * whose page defines no Node globals, so a bundle that reads `process.env` stops with a ReferenceError before its host
 * starts and no card or panel opens. The bundles are the files `scripts/generate-phone-cards.ts` writes.
 */
const BUNDLES = [
  "ios/Infinitary/InfinitaryApp/CardAssets/CardCatalog.generated.js",
  "ios/Infinitary/InfinitaryApp/CardAssets/CardHost.generated.js",
  "ios/Infinitary/InfinitaryApp/CardAssets/PanelHost.generated.js",
  "ios/Infinitary/InfinitaryApp/CardAssets/ChangeLines.generated.js",
  "android/app/src/main/assets/cards/CardCatalog.generated.js",
  "android/app/src/main/assets/cards/CardHost.generated.js",
  "android/app/src/main/assets/cards/PanelHost.generated.js",
  "android/app/src/main/assets/cards/ChangeLines.generated.js",
];

describe("the phone card bundles", () => {
  it.each(BUNDLES)("never read process.env: %s", (path) => {
    expect(phoneFile(path)).not.toMatch(/\bprocess\.env\b/);
  });
});

/** What the page that draws a change's lines adds to each app, Diffs and its languages among it, in bytes. */
const LINES_LIMIT = 4_900_000;
const LINES_LIMIT_COMPRESSED = 800_000;

describe.each(["ios/Infinitary/InfinitaryApp/CardAssets", "android/app/src/main/assets/cards"])(
  "the page for a change's lines in %s",
  (folder) => {
    it("stays under its size limit", () => {
      const code = phoneFile(`${folder}/ChangeLines.generated.js`);
      expect(Buffer.byteLength(code)).toBeLessThan(LINES_LIMIT);
      expect(gzipSync(code).byteLength).toBeLessThan(LINES_LIMIT_COMPRESSED);
    });

    it("ships with the licenses of the code it carries", () => {
      for (const [name, source] of [
        ["pierre-diffs-LICENSE", "node_modules/@pierre/diffs/LICENSE.md"],
        ["pierre-diffs-OTHER-LICENSES", "packaging/pierre-diffs-other-licenses.txt"],
      ])
        expect(phoneFile(`${folder}/${name}.generated.txt`)).toBe(
          readFileSync(join(__dirname, "..", source ?? ""), "utf8"),
        );
    });
  },
);

// INF-16784's part 3 (the captain's ask: "feels like there's unnecessary coupling here"): a host carries card code only,
// and a module brought in from outside it is refused with the way it came in. The imports are real ones the card host
// had before its shared modules were split.
describe("a phone host's modules that are not card code", () => {
  const host = "ios/Infinitary/CardRuntime/cardHost.ts";
  const reads = "ios/Infinitary/CardRuntime/phoneReads.ts";
  const imports = new Map([
    [host, [reads, "src/shared/cardParts.ts"]],
    [reads, ["src/shared/taskWaiting.ts"]],
    ["src/shared/taskWaiting.ts", ["src/shared/taskMoves.ts"]],
    ["src/shared/taskMoves.ts", ["src/shared/recordBar.ts"]],
    ["src/shared/recordBar.ts", ["src/shared/tasks.ts"]],
  ]);
  const cardOnly = [host, reads, "src/shared/cardParts.ts", "src/shared/taskMoves.ts"];

  it("are refused once per way in, naming the import chain from the host", () => {
    const refusals = strayModules(
      host,
      [...cardOnly, "src/shared/recordBar.ts", "src/shared/tasks.ts"],
      imports,
    );
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain(
      "ios/Infinitary/CardRuntime/cardHost.ts -> ios/Infinitary/CardRuntime/phoneReads.ts -> src/shared/taskWaiting.ts -> src/shared/taskMoves.ts -> src/shared/recordBar.ts (1 more behind it)",
    );
  });

  it("are not looked for among what the bundler read and dropped", () => {
    expect(strayModules(host, cardOnly, imports)).toEqual([]);
  });
});
