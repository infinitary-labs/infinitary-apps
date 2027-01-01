import { resolve } from "node:path";
import { expect, it } from "vitest";
import { MAC_UNIT_FILES } from "../scripts/mac-unit-tests.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

const root = resolve(import.meta.dirname, "..");
const probe = "src/main/host/chrome/chromeEngine.scale.integration.test.ts";

// docs/test-cohorts/chrome-scale-probe.md: the screen-scale probe (a click and the wheel
// reach a frame from another site on a 2x screen) must rerun when the code it runs changes, and
// belongs to the Mac lane.
it("keeps the screen-scale probe chosen for the code it runs, and in the Mac lane", () => {
  for (const owner of [
    "src/main/host/pageProtocol.ts",
    "src/main/host/pageScale.ts",
    "src/main/host/pageStill.ts",
  ])
    expect(directUnitReach([owner], [probe], root)).toEqual([probe]);
  expect(MAC_UNIT_FILES).toContain(probe);
});
