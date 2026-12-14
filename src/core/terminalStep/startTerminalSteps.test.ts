import type { WorkDeviceVersion } from "@core/connection/connectionTypes";
import type { DeviceView } from "@shared/devices";
import { TERMINAL_HOME_ID } from "@shared/terminalStep";
import { describe, expect, it } from "vitest";
import { terminalStepComputers } from "./startTerminalSteps";

const pairedAt = Date.parse("2026-11-02T09:00:00Z");
const devices: DeviceView[] = [
  { id: "studio", kind: "mac", name: "Studio", pairedAt, system: "macos" },
  { id: "old-mini", kind: "work", name: "Old mini", pairedAt, system: "macos" },
  { id: "build-box", kind: "work", name: "Build box", pairedAt, system: "linux" },
  { id: "phone", kind: "view", name: "iPhone", pairedAt, system: "ios" },
];
const versions: Record<string, WorkDeviceVersion> = {
  studio: { contract: "1", takesWork: true, changes: ["terminal-step", "terminal-step-fill"] },
  "old-mini": { contract: "1", takesWork: true, changes: ["terminal-step"] },
  "build-box": { contract: "1", takesWork: true, changes: ["terminal-step", "terminal-step-fill"] },
};

function computers(platform: NodeJS.Platform) {
  return terminalStepComputers({
    homeName: () => "MacBook Pro",
    platform,
    devices: { list: () => devices },
    workDevices: { version: (id) => versions[id] },
  })();
}

// The captain asked for a button that fills a step's command in at an iTerm
// prompt (docs/required-actions.md, "Fill in iTerm"): only a Mac has iTerm,
// and a paired Mac takes the order only once its version lists the change.
describe("terminalStepComputers", () => {
  it("offers Fill in iTerm on a Mac home and on a paired Mac whose version lists the change", () => {
    expect(computers("darwin")).toEqual([
      { id: TERMINAL_HOME_ID, name: "MacBook Pro", opens: true, fills: true },
      { id: "studio", name: "Studio", opens: true, fills: true },
      { id: "old-mini", name: "Old mini", opens: true, fills: false },
      { id: "build-box", name: "Build box", opens: true, fills: false },
    ]);
  });

  it("offers no Fill in iTerm on a home that is not a Mac", () => {
    expect(computers("win32")[0]).toEqual({
      id: TERMINAL_HOME_ID,
      name: "MacBook Pro",
      opens: true,
      fills: false,
    });
  });
});
