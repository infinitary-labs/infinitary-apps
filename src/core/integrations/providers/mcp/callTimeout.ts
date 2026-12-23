import { DEFAULT_CALL_TIMEOUT_MS, type McpRuns, parseRuns } from "./runs";

/**
 * The limit a program server's line sets with `MCP_CALL_TIMEOUT=seconds`
 * before the program, in milliseconds; the default for a line without it, an
 * address, or a value that is not a whole number of seconds a timer can hold.
 */
export function callTimeoutMs(line: string): number {
  let runs: McpRuns;
  try {
    runs = parseRuns(line);
  } catch {
    return DEFAULT_CALL_TIMEOUT_MS;
  }
  if (runs.kind !== "program") return DEFAULT_CALL_TIMEOUT_MS;
  const text = runs.env.MCP_CALL_TIMEOUT;
  if (text === undefined || !/^\d+$/.test(text)) return DEFAULT_CALL_TIMEOUT_MS;
  const seconds = Number(text);
  // A timer holds at most 2^31 - 1 milliseconds; a longer one would fire at once.
  return seconds >= 1 && seconds * 1000 <= 2 ** 31 - 1 ? seconds * 1000 : DEFAULT_CALL_TIMEOUT_MS;
}
