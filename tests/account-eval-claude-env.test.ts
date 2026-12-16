import { describe, expect, it, vi } from "vitest";
import {
  type AccountModel,
  claudeConnection,
  evaluationClaudeSessionEnv,
  workspaceClaudeSessionEnv,
} from "../scripts/evals/runner.ts";

const captured = vi.hoisted(() => ({
  env: undefined as ((folder?: string) => NodeJS.ProcessEnv) | undefined,
}));

vi.mock("../src/core/claude/session.ts", () => ({
  createClaudeSessionFactory: (deps: { env?: (folder?: string) => NodeJS.ProcessEnv }) => {
    captured.env = deps.env;
    return {};
  },
}));

function expectHostEnv(env: NodeJS.ProcessEnv | undefined) {
  expect(typeof env?.PATH).toBe("string");
  expect(env?.PATH?.length ?? 0).toBeGreaterThan(0);
  expect(env?.["0"]).toBeUndefined();
}

describe("a Claude session's environment in an evaluation", () => {
  const folder = "/nonexistent/infinitary-eval-session-folder";

  it("reads the host environment for the session's folder, never the folder string as an environment", () => {
    expectHostEnv(workspaceClaudeSessionEnv(folder));
    expectHostEnv(evaluationClaudeSessionEnv(folder));
  });

  it("opens a Claude connection with that environment for the session's folder", () => {
    const role: AccountModel = {
      accountId: "account",
      accountLabel: "Account",
      provider: "claude",
      model: "claude-model",
      backend: "claude",
    };
    claudeConnection(role, folder, {} as never);
    expectHostEnv(captured.env?.(folder));
  });
});
