import { describe, expect, it } from "vitest";
import { batchRunsAndroid } from "../scripts/affected-android";
import { partReach, phoneDecision, requestedParts } from "../scripts/affected-phone";
import { ANDROID_PARTS, journeyReach } from "../scripts/android-test-plan";
import { unownedPhoneFiles } from "../scripts/phone-part-owners";

describe("architecture maps in the phone ownership check", () => {
  it("excludes map files but retains unowned near-misses as phone inputs", () => {
    const maps = [
      "ios/.architecture.json",
      "ios/Infinitary/.architecture.json",
      "ios/Infinitary/InfinitaryApp/de.lproj/.architecture.json",
    ];
    const nearMisses = [
      "ios/x/.architecture.json.bak",
      "ios/.architecture.jsonx",
      "ios/x/architecture.json",
    ];
    const paths = [...maps, ...nearMisses];
    for (let mask = 0; mask < 1 << paths.length; mask++) {
      const selected = paths.filter((_, index) => mask & (1 << index));
      const expected = nearMisses.filter((_, index) => mask & (1 << (index + maps.length)));
      expect(unownedPhoneFiles(selected)).toEqual(expected);
      expect(phoneDecision(selected)).toEqual({ run: expected.length > 0, reasons: expected });
    }
    const known = "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/ApprovalKey.swift";
    const reach = partReach([known], "", [], () => undefined);
    expect(requestedParts([...maps, known], reach)).toEqual(requestedParts([known], reach));
  });

  it("excludes Android maps from batch and journey selection but keeps near-misses", () => {
    const maps = ["android/.architecture.json", "android/app/.architecture.json"];
    const nearMiss = "android/.architecture.json.bak";
    expect(batchRunsAndroid(maps)).toBe(false);
    expect(journeyReach(maps).parts).toEqual([]);
    expect(batchRunsAndroid([nearMiss])).toBe(true);
    expect(journeyReach([nearMiss]).parts).toEqual(ANDROID_PARTS.map((part) => part.name));
  });
});
