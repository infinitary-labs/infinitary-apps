import { test } from "vitest";
import { checkPagerClearOfCorner } from "./packedPager";

/** The room the card's head keeps for the pager follows the pager's measured width, so a two-digit page count and the new count never run under the head's words. */
test("a stack of twelve cards keeps the pager clear of the corner buttons", async () => {
  await checkPagerClearOfCorner("ltr", 9);
});
