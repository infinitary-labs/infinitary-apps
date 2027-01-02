import { describe, expect, it } from "vitest";
import { strayModules } from "../scripts/phone-card-modules";
import { withinPhoneScriptLimit } from "../scripts/phone-script-limit";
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
  "android/app/src/main/assets/cards/CardCatalog.generated.js",
  "android/app/src/main/assets/cards/CardHost.generated.js",
  "android/app/src/main/assets/cards/PanelHost.generated.js",
];

describe("the phone card bundles", () => {
  it.each(BUNDLES)("never read process.env: %s", (path) => {
    expect(phoneFile(path)).not.toMatch(/\bprocess\.env\b/);
  });
});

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

// INF-26665: "Add a size limit that fails a check, so this cannot return unseen." The phone's Settings script had grown
// from 1.7 MB to 19.7 MB in one change, and every connection waited for it. The limit counts bytes, as the file weighs.
describe("a script the phone apps load as they connect", () => {
  it("is refused over its limit, naming the file and its weight", () => {
    const script = "é".repeat(2_500_000);
    expect(withinPhoneScriptLimit("SettingsWords.generated.js", script)).toBe(script);
    expect(() => withinPhoneScriptLimit("SettingsWords.generated.js", script.repeat(4))).toThrow(
      "SettingsWords.generated.js weighs 20.0 MB, over its limit of 5 MB",
    );
  });
});
