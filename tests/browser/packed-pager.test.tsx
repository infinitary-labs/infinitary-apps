import { test } from "vitest";
import { checkPagerClearOfCorner } from "./packedPager";

/** INA-36's packed layout, left-to-right: the pager clears the card's corner buttons and the task's title keeps its room. */
test("the pager stands in the card's top row clear of the corner buttons and the task's title, reading ltr", async () => {
  await checkPagerClearOfCorner("ltr");
});
