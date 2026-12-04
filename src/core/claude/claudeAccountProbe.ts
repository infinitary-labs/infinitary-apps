import { CREDITS_REFUSED_ERRORS, REFUSED_ERRORS } from "@shared/authFailure";
import type { ClaudeProbe } from "./claudeAccounts";
import { type RunClaude, runClaude } from "./claudeCli";

/** The cheapest model, asked one word: the test of a token costs next to nothing. */
const PROBE_MODEL = "claude-haiku-5-5";
export const PROBE_TIMEOUT_MS = 60_000;

/**
 * Asks Claude once on a setup token ("Test and save", docs/claude-accounts.md):
 * the client's own print mode with the token as its login and no saved
 * session, so it is the request a turn would make and nothing it leaves
 * behind. The answer is read from the client's result: a refusal names the
 * typed reason Claude gave, a lost sign-in is its own answer, and anything
 * else (no client, no network, a timeout) is that Claude was not reached.
 * The token goes in the child's environment only and never into an answer.
 */
export async function probeClaudeToken(
  token: string,
  run: RunClaude = runClaude,
): Promise<ClaudeProbe> {
  let out: { code: number | null; stdout: string; stderr: string };
  try {
    out = await run(
      [
        "-p",
        "ok",
        "--output-format",
        "json",
        "--max-turns",
        "1",
        "--no-session-persistence",
        "--model",
        PROBE_MODEL,
      ],
      "",
      { timeoutMs: PROBE_TIMEOUT_MS, env: { CLAUDE_CODE_OAUTH_TOKEN: token } },
    );
  } catch {
    return { ok: false, kind: "unreachable" };
  }
  return readProbe(out.stdout, out.stderr, token);
}

/** The typed reason in the client's words, as the provider's support quotes it. */
export function readProbe(stdout: string, stderr: string, token: string): ClaudeProbe {
  const text = `${stdout}\n${stderr}`.split(token).join("");
  let result: { is_error?: boolean; api_error_status?: number | null } | undefined;
  try {
    result = JSON.parse(stdout.trim().split("\n").pop() ?? "") as typeof result;
  } catch {
    result = undefined;
  }
  if (result && result.is_error !== true) return { ok: true };
  const typed = [...REFUSED_ERRORS, ...CREDITS_REFUSED_ERRORS].find((error) =>
    text.includes(error),
  );
  const status = result?.api_error_status;
  if (typed) {
    return { ok: false, kind: "refused", said: typed + (status ? `, HTTP ${status}` : "") };
  }
  if (status === 401 || /authentication_failed|invalid.{0,20}token|Invalid API key/i.test(text)) {
    return { ok: false, kind: "signed-out" };
  }
  return { ok: false, kind: "unreachable" };
}
