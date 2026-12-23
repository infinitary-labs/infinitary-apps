import { describe, expect, it } from "vitest";
import { callTimeoutMs } from "./callTimeout";
import { DEFAULT_CALL_TIMEOUT_MS, runsWithKeys } from "./runs";

// A program server may set a call time limit above 60 seconds; a server without one keeps 60.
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

  it("stays on the line as written when other values move into Secrets", () => {
    expect(runsWithKeys("MCP_CALL_TIMEOUT=300 TOKEN=abc node s.js", { TOKEN: "ref-1" })).toBe(
      "MCP_CALL_TIMEOUT=300 TOKEN={secret:ref-1} node s.js",
    );
  });
});
