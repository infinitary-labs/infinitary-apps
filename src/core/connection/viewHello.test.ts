import { describe, expect, it } from "vitest";
import { lookFor } from "./cardCompatibility";
import { unnumberedFor, unreadLook, viewHas } from "./viewHello";

// A view that says `android` gets the rules a phone gets
// (`ios`): it has only what its hello lists, and no unnumbered push.
describe("a view's hello that says android", () => {
  const android = { protocolVersion: "16.0.0", system: "android", changes: ["card-files"] };
  const ios = { ...android, system: "ios" };
  const mac = { protocolVersion: "16.0.0", system: "macos" };

  it("has only the changes it lists, as an iPhone does, whatever major it speaks", () => {
    expect(viewHas(android, "card-files")).toBe(true);
    expect(viewHas(android, "font-choice")).toBe(false);
    expect(viewHas(ios, "font-choice")).toBe(viewHas(android, "font-choice"));
    expect(viewHas(mac, "font-choice")).toBe(true);
  });

  it("is sent no unnumbered push, as an iPhone is not", () => {
    expect(unnumberedFor(android, "computer-readings-live")).toBe("none");
    expect(unnumberedFor(ios, "computer-readings-live")).toBe("none");
    expect(unnumberedFor(mac, "computer-readings-live")).toBe("live");
  });
});

// A view reads the device list's system word strictly, so a view whose hello
// does not list `android-system` reads `ios` for an Android phone instead.
describe("a device list sent to a view that may not know android", () => {
  const pixel = { id: "d-pixel", name: "Kun's Pixel", kind: "view", system: "android" };
  const mac = { id: "d-mac", name: "Studio Mac", kind: "work", system: "macos" };
  const older = { protocolVersion: "16.0.0", system: "macos", changes: ["card-files"] };
  const newer = { ...older, changes: ["card-files", "android-system"] };

  it("says ios for an android phone to a view that does not list android-system", () => {
    const unread = unreadLook(older);
    expect(unread).toContain("androidSystem");
    expect(lookFor("inf:devices", [pixel, mac], unread)).toEqual([
      { ...pixel, system: "ios" },
      mac,
    ]);
    expect(lookFor("inf:devices:push", pixel, unread)).toEqual({ ...pixel, system: "ios" });
  });

  it("leaves android as it is for a view that lists android-system", () => {
    const unread = unreadLook(newer);
    expect(unread).not.toContain("androidSystem");
    expect(lookFor("inf:devices", [pixel, mac], unread)).toEqual([pixel, mac]);
  });
});
