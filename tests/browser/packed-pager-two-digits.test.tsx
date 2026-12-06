import { test } from "vitest";
import { checkPagerClearOfCorner } from "./packedPager";

/** INA-36's review (F2): the pager's room follows its measured width, so a two-digit page count never runs over the corner's buttons. */
test("a stack of twelve cards keeps the pager clear of the corner buttons", async () => {
  await checkPagerClearOfCorner("ltr", 9);
});
