import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KiroAccountBackend, type KiroCommand } from "./kiroAccountBackend";

const roots: string[] = [];
const ref = (dir: string) => ({ providerId: "kiro", accountId: "a1", dir });

async function accountRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kiro-account-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("KiroAccountBackend", () => {
  it("uses CLI 3.8.2 commands, parses model_id, and isolates both vendor roots", async () => {
    const dir = await accountRoot();
    const seen: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const run: KiroCommand = async (args, _root, env) => {
      seen.push({ args: [...args], env });
      if (args[0] === "login") return JSON.stringify({ email: "person@example.test" });
      if (args[0] === "chat")
        return JSON.stringify({ models: [{ model_id: "kiro-chat", model_name: "Kiro Chat" }] });
      return `${JSON.stringify({ email: "person@example.test" })}\n\nProfile: KiroProfile`;
    };
    const backend = new KiroAccountBackend({ run });

    await backend.login({
      ...ref(dir),
      type: "oauth",
      bridge: { notify() {}, prompt: async () => "", openExternal: async () => {} },
    });

    expect(backend.binding(ref(dir))).toEqual({ via: "kiro-root", rootDir: dir });
    expect(backend.models("a1")).toEqual([{ id: "kiro-chat", name: "Kiro Chat" }]);
    expect((await backend.status(ref(dir))).identity).toEqual({ label: "person@example.test" });
    expect(seen.map(({ args }) => args)).toEqual([
      ["login"],
      ["chat", "--list-models", "--format", "json"],
      ["whoami", "--format", "json"],
    ]);
    for (const call of seen) expect(call.env).toMatchObject({ KIRO_HOME: dir, XDG_DATA_HOME: dir });
  });

  it("does not treat an unreachable vendor command as sign-out", async () => {
    const dir = await accountRoot();
    const backend = new KiroAccountBackend({
      run: async () => {
        throw new Error("network unavailable");
      },
    });
    await expect(backend.health(ref(dir))).resolves.toMatchObject({
      state: "degraded",
      reason: "unavailable",
    });
  });

  it("maps a vendor refusal to an unsigned account and does not invent renewal", async () => {
    const dir = await accountRoot();
    const backend = new KiroAccountBackend({
      run: async () => {
        throw new Error("not logged in");
      },
    });
    await expect(backend.health(ref(dir))).resolves.toEqual({ state: "unsigned" });
    await expect(backend.renew(ref(dir), "proactive")).resolves.toEqual({
      outcome: "unsupported",
    });
  });
});
