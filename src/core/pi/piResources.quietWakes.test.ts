import { describe, expect, it } from "vitest";
import { withAppToolWords } from "../axi/appToolWords";
import { buildFirstmateSystemPrompt, crewmateBackendNote } from "./piResources";

// A long command a Claude crewmate runs in the foreground with & or nohup is invisible to
// the app, which is how a stuck wait loop went unseen; the served text says so to Claude
// crewmates only, and tells the first mate a quiet wake is a stall to settle.
const BACKGROUND =
  "Start a long command with your bash tool's background option, never with & or nohup in a foreground call";
const STALL =
  "A quiet or work-stopped wake is a stall to settle: take a read-only look at what the open call waits on, or interrupt the crewmate and steer it; never dismiss one because the job is expected to take that long.";

describe("the served text on quiet turns", () => {
  it("tells a Claude crewmate, in either tool form, to start long commands with the background option", () => {
    for (const mode of ["tools", "commands"] as const) {
      expect(withAppToolWords(mode, () => crewmateBackendNote("claude"))).toContain(BACKGROUND);
    }
  });

  it("does not tell the other crewmates the Claude-only line", () => {
    for (const mode of ["tools", "commands"] as const) {
      for (const backend of ["pi", "antigravity"] as const) {
        expect(withAppToolWords(mode, () => crewmateBackendNote(backend))).not.toContain(
          BACKGROUND,
        );
      }
    }
  });

  it("tells the first mate a quiet or work-stopped wake is a stall to settle", () => {
    expect(buildFirstmateSystemPrompt()).toContain(STALL);
  });
});
