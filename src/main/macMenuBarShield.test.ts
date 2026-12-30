import { describe, expect, it } from "vitest";
import { type ListedWindow, shieldOver } from "./macMenuBarShield";

// Window lists read from a notched 1728 x 1117 MacBook display (docs/glance.md, "Hidden").
const strip = { x: 0, y: 0, width: 1728, height: 33 };
const menuBar: ListedWindow = {
  layer: 24,
  owner: "Window Server",
  x: 0,
  y: 0,
  width: 1728,
  height: 33,
};
const agent: ListedWindow = {
  layer: 25,
  owner: "MenuBarAgent",
  x: 0,
  y: 0,
  width: 1728,
  height: 33,
};
const app: ListedWindow = { layer: 0, owner: "Safari", x: 0, y: 33, width: 1728, height: 1084 };

describe("the menu bar agent's window on a display's strip", () => {
  it("is found when a window is full screen", () => {
    expect(shieldOver([menuBar, agent, app], strip)).toBe(true);
  });
  it("is absent with the menu bar showing or a maximized window", () => {
    expect(shieldOver([menuBar, app], strip)).toBe(false);
  });
  it("is not taken from another display's strip", () => {
    expect(shieldOver([agent], { ...strip, x: 1728 })).toBe(false);
  });
  it("is not taken from another owner or layer", () => {
    expect(
      shieldOver(
        [
          { ...agent, owner: "Safari" },
          { ...agent, layer: 24 },
        ],
        strip,
      ),
    ).toBe(false);
  });
  it("is not taken from a window of the agent that is taller or narrower than the strip", () => {
    expect(
      shieldOver(
        [
          { ...agent, height: 300 },
          { ...agent, width: 400 },
        ],
        strip,
      ),
    ).toBe(false);
  });
});
