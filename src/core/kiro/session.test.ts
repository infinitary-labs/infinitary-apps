import { describe, expect, it } from "vitest";
import type { SessionSpec } from "../session/session";
import { createKiroSessionFactory } from "./session";

const factory = createKiroSessionFactory({ clientVersion: "test" });

function spec(overrides: Partial<SessionSpec> = {}): SessionSpec {
  return {
    machine: "local",
    owner: "task-kiro",
    cwd: "/tmp/project",
    binding: { backend: "kiro", accountId: "account", rootDir: "/tmp/kiro-root" },
    thinking: { level: "off" },
    instructions: { base: "Answer plainly." },
    builtins: "none",
    tools: [],
    shape: { turns: "rolling", record: { dir: "/tmp/kiro-record" } },
    ...overrides,
  };
}

describe("Kiro ACP session factory", () => {
  it("rejects bindings from another backend before starting a process", async () => {
    await expect(
      factory.open({ ...spec(), binding: { backend: "pi", runtime: {} as never } }),
    ).rejects.toThrow("Kiro cannot open a pi binding");
  });

  it("rejects sessions placed on another computer", async () => {
    await expect(factory.open(spec({ machine: "laptop" }))).rejects.toThrow(
      "cannot run on machine laptop",
    );
  });

  it("admits native steer and refuses a role that requires queued steer", async () => {
    await expect(factory.open(spec({ needs: { steer: "followup-queue" } }))).rejects.toThrow(
      "cannot steer the way this session needs",
    );
  });

  it("passes the account root to Kiro ACP through both isolation variables", async () => {
    let seen: { env: NodeJS.ProcessEnv; root: string } | undefined;
    await expect(
      createKiroSessionFactory({
        clientVersion: "test",
        launch: (env, root) => {
          seen = { env, root };
          return undefined;
        },
      }).open(spec()),
    ).rejects.toThrow("Kiro CLI is not installed");
    expect(seen?.root).toBe("/tmp/kiro-root");
    expect(seen?.env).toMatchObject({
      KIRO_HOME: "/tmp/kiro-root",
      XDG_DATA_HOME: "/tmp/kiro-root",
    });
  });
});
