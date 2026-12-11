import { describe, expect, it } from "vitest";
import { unownedPhoneFiles } from "../scripts/phone-part-owners";

describe("architecture maps in the phone ownership check", () => {
  it("accepts maps in iOS folders without hiding an unowned phone file", () => {
    const names = [
      "Infinitary",
      "InfinitaryApp",
      "InfinitaryKit",
      "Sources",
      "CardRuntime",
      "de.lproj",
    ];
    let seed = 271828;
    const folders = ["ios"];
    for (let i = 0; i < 512; i++) {
      let folder = "ios";
      for (let depth = 0; depth < 1 + (i % 5); depth++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        folder += `/${names[seed % names.length]}`;
      }
      folders.push(folder);
    }
    const maps = folders.map((folder) => `${folder}/.architecture.json`);
    const unowned = "ios/UnownedPhoneArchitectureProbe.swift";
    expect(unownedPhoneFiles([...maps, unowned])).toEqual([unowned]);
  });
});
