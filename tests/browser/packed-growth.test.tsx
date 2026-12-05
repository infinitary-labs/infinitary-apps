import { test } from "vitest";
import { checkGrowthReachesCap } from "./packedGrowth";

/** INA-36's packed layout: a card ends at its words, so late content must grow it (see packedGrowth.ts). */
test("a body that grows after its card shows takes the card up to its cap", async () => {
  await checkGrowthReachesCap(false);
});
