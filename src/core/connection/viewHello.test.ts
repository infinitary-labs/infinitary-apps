import { describe, expect, it } from "vitest";
import { unnumberedFor, viewHas } from "./viewHello";

// SCR-30 piece 4: a view that says `android` gets the rules a phone gets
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
