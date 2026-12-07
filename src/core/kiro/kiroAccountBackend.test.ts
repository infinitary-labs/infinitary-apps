import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KiroAccountBackend, type KiroCommand } from "./kiroAccountBackend";

const ref = (dir: string) => ({ providerId: "kiro", accountId: "a1", dir });

describe("KiroAccountBackend", () => {
  it("keeps the vendor root as the binding and exposes only identity and models", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kiro-account-"));
    const seen: string[][] = [];
    const run: KiroCommand = async (args) => {
      seen.push([...args]);
      if (args[0] === "auth" && args[1] === "login")
        return JSON.stringify({ email: "person@example.test" });
      if (args[0] === "models")
        return JSON.stringify({ models: [{ id: "kiro-chat", name: "Kiro Chat" }] });
      return JSON.stringify({ email: "person@example.test" });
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
    expect(seen).toEqual([
      ["auth", "login"],
      ["models", "--json"],
      ["auth", "status", "--json"],
    ]);
  });

  it("does not treat an unreachable vendor command as sign-out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kiro-account-"));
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

  it("maps a vendor refusal to an unsigned account and supports renewal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kiro-account-"));
    const backend = new KiroAccountBackend({
      run: async (args) => {
        if (args[1] === "renew") throw new Error("not signed in");
        if (args[1] === "status") throw new Error("not signed in");
        return JSON.stringify({});
      },
    });
    await expect(backend.health(ref(dir))).resolves.toEqual({ state: "unsigned" });
    await expect(backend.renew(ref(dir), "proactive")).resolves.toEqual({
      outcome: "no_credential",
    });
  });
});
