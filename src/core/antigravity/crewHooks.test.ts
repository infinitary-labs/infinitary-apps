import { describe, expect, it } from "vitest";
import { appToolCall } from "./crewHooks";

// The program gives a crewmate the app's tools by their own names, so its
// permission question may name one bare, after its server, or in a title
// (docs/action-gate.md, "Antigravity"): each must run as an app tool, never
// reach the gate, or Ask first would stop a crewmate's own report.
const own = new Set(["report", "emit_card", "note_progress"]);

describe("appToolCall", () => {
  it("reads an app tool in every form the program names it", () => {
    expect(appToolCall({ kind: "other", title: "report" }, own)).toBe(true);
    expect(appToolCall({ kind: "other", title: "infinitary/emit_card" }, own)).toBe(true);
    expect(appToolCall({ kind: "other", title: "Run mcp_infinitary_note_progress" }, own)).toBe(
      true,
    );
    expect(appToolCall({ title: "Tool call", rawInput: { name: "report" } }, own)).toBe(true);
    expect(appToolCall({ kind: "other", name: "mcp_infinitary_report" }, own)).toBe(true);
  });

  it("leaves the program's own calls and other servers' tools to the gate", () => {
    expect(appToolCall({ kind: "execute", title: "report" }, own)).toBe(false);
    expect(appToolCall({ kind: "edit", title: "emit_card" }, own)).toBe(false);
    expect(appToolCall({ kind: "other", title: "other_server/report_bug" }, own)).toBe(false);
    expect(appToolCall({ kind: "other", title: "mcp_github_create_issue" }, own)).toBe(false);
    expect(appToolCall({ kind: "other", title: "infinitary/delete_everything" }, own)).toBe(false);
  });
});
