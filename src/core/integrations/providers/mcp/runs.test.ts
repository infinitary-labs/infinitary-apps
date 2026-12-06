import { describe, expect, it } from "vitest";
import { callTimeoutMs, DEFAULT_CALL_TIMEOUT_MS, parseRuns, STAYS_ON_LINE } from "./runs";

// SCR-56: each server may set a call time limit above 60 seconds; a server without one keeps 60.
describe("callTimeoutMs", () => {
  it("keeps 60 seconds for a line with no setting", () => {
    expect(callTimeoutMs("node server.js --stdio")).toBe(60_000);
    expect(DEFAULT_CALL_TIMEOUT_MS).toBe(60_000);
  });

  it("reads seconds set before the program", () => {
    expect(callTimeoutMs("MCP_CALL_TIMEOUT=300 node server.js")).toBe(300_000);
    expect(callTimeoutMs("NAME=x MCP_CALL_TIMEOUT=120 node server.js")).toBe(120_000);
  });

  it("keeps 60 seconds for a value that is not whole seconds in range, and for an address", () => {
    for (const line of [
      "MCP_CALL_TIMEOUT=soon node s.js",
      "MCP_CALL_TIMEOUT=1.5 node s.js",
      "MCP_CALL_TIMEOUT=0 node s.js",
      "MCP_CALL_TIMEOUT=9999999999 node s.js",
      "https://example.com/mcp",
      "",
    ])
      expect(callTimeoutMs(line)).toBe(60_000);
  });

  it("stays on the line, never kept as a key", () => {
    expect(STAYS_ON_LINE.has("MCP_CALL_TIMEOUT")).toBe(true);
    expect(parseRuns("MCP_CALL_TIMEOUT=300 node s.js")).toMatchObject({
      kind: "program",
      command: "node",
    });
  });
});
