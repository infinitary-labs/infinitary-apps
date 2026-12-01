import { describe, expect, it } from "vitest";
import { probeClaudeToken, readProbe } from "./claudeAccountProbe";

const TOKEN = "sk-ant-oat01-TESTTESTTESTTESTTESTTEST";

describe("the test of a setup token", () => {
  it("is accepted when the client answers", () => {
    expect(readProbe('{"is_error":false,"result":"ok"}', "", TOKEN)).toEqual({ ok: true });
  });

  it("reads the typed refusal and its status", () => {
    const out = JSON.stringify({
      is_error: true,
      api_error_status: 403,
      result: "oauth_org_not_allowed",
    });
    expect(readProbe(out, "", TOKEN)).toEqual({
      ok: false,
      kind: "refused",
      said: "oauth_org_not_allowed, HTTP 403",
    });
    expect(
      readProbe(JSON.stringify({ is_error: true, result: "billing_error" }), "", TOKEN),
    ).toEqual({
      ok: false,
      kind: "refused",
      said: "billing_error",
    });
  });

  it("reads a 401 as a token Claude no longer takes", () => {
    const out = JSON.stringify({ is_error: true, api_error_status: 401, result: "x" });
    expect(readProbe(out, "", TOKEN)).toMatchObject({ ok: false, kind: "signed-out" });
  });

  it("reads anything else as Claude not reached", () => {
    expect(readProbe("", "spawn failed", TOKEN)).toEqual({ ok: false, kind: "unreachable" });
    expect(readProbe(JSON.stringify({ is_error: true, result: "overloaded" }), "", TOKEN)).toEqual({
      ok: false,
      kind: "unreachable",
    });
  });

  it("hands the token only in the child's environment, never in its arguments", async () => {
    const seen: { args: string[]; env?: Record<string, string | undefined> }[] = [];
    const answer = await probeClaudeToken(TOKEN, async (args, _configDir, options) => {
      seen.push({ args, env: options?.env });
      return { code: 0, stdout: '{"is_error":false}', stderr: "" };
    });
    expect(answer).toEqual({ ok: true });
    expect(seen[0]?.args.join(" ")).not.toContain(TOKEN);
    expect(seen[0]?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
  });

  it("never lets the token into what it says", async () => {
    const answer = await probeClaudeToken(TOKEN, async () => ({
      code: 1,
      stdout: JSON.stringify({
        is_error: true,
        api_error_status: 403,
        result: `${TOKEN} oauth_org_not_allowed`,
      }),
      stderr: TOKEN,
    }));
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });

  it("reads a client that cannot start as Claude not reached", async () => {
    expect(
      await probeClaudeToken(TOKEN, async () => {
        throw new Error("ENOENT");
      }),
    ).toEqual({ ok: false, kind: "unreachable" });
  });
});
