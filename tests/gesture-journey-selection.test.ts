import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { select } from "../scripts/affected-journeys";

// The gate review requires its real-Electron journey when either gate module changes.
it("selects the gesture journey for either frame gesture module", () => {
  const specs = readdirSync(new URL("./e2e/", import.meta.url))
    .filter((file) => file.endsWith(".spec.ts"))
    .map((file) => `tests/e2e/${file}`);
  const read = (file: string) => {
    try {
      return readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    } catch {
      return undefined;
    }
  };
  for (const changed of [
    "src/renderer/src/plugins/frames/frameActivation.ts",
    "src/renderer/src/plugins/frames/frameFocus.ts",
  ]) {
    expect(
      select({ changed: [changed], sourceDiff: "", specs, read }).has(
        "tests/e2e/panel-gesture.spec.ts",
      ),
    ).toBe(true);
  }
});

// The stale-focus repair must exercise panel action and card gates when frame focus changes.
it("selects panel action journeys when frame focus changes", () => {
  const specs = readdirSync(new URL("./e2e/", import.meta.url))
    .filter((file) => file.endsWith(".spec.ts"))
    .map((file) => `tests/e2e/${file}`);
  const read = (file: string) => {
    try {
      return readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    } catch {
      return undefined;
    }
  };
  const selected = select({
    changed: ["src/renderer/src/plugins/frames/frameFocus.ts"],
    sourceDiff: "",
    specs,
    read,
  });
  for (const file of [
    "panel-focus-gates.spec.ts",
    "panel-settings-change.spec.ts",
    "panel-kept-files.spec.ts",
    "row-press-card-appears.spec.ts",
    "panel-cards.spec.ts",
    "panel-tasks.spec.ts",
  ]) {
    expect(selected.has(`tests/e2e/${file}`), file).toBe(true);
  }
});
