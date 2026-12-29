import { describe, expect, it } from "vitest";
import { commandCodeProvider } from "./commandCode";
import { COMMAND_CODE_MODELS } from "./commandCodeModels";

/**
 * The Command Code provider row an account's Pi runtime registers: it serves
 * the shipped catalog under the provider id, asks for a Studio key by that
 * name, and takes a stored key only, never CMD_API_KEY or COMMAND_CODE_API_KEY
 * from the computer's environment.
 */
describe("the Command Code provider", () => {
  it("serves the shipped catalog under the command-code id with the Studio key prompt", () => {
    const provider = commandCodeProvider();
    expect(provider.id).toBe("command-code");
    expect(provider.name).toBe("Command Code");
    expect(provider.getModels().map((model) => model.id)).toEqual(
      COMMAND_CODE_MODELS.map((model) => model.id),
    );
    expect(provider.auth.apiKey?.name).toBe("Command Code Studio key");
  });

  it("resolves a stored Studio key, and never an environment key", async () => {
    const auth = commandCodeProvider().auth.apiKey;
    if (!auth) throw new Error("Command Code provider has no key auth");
    const read = new Set<string>();
    const ctx = {
      env: async (name: string) => {
        read.add(name);
        return "key-set-on-the-computer";
      },
      fileExists: async () => false,
    };
    const signal = new AbortController().signal;
    // CMD_API_KEY and COMMAND_CODE_API_KEY on the computer answer nothing.
    expect(await auth.resolve({ ctx, signal })).toBeUndefined();
    expect(
      await auth.resolve({
        ctx,
        signal,
        credential: { type: "api_key", key: "sk-studio-from-the-person" },
      }),
    ).toMatchObject({ auth: { apiKey: "sk-studio-from-the-person" }, source: "stored credential" });
    expect([...read]).toEqual([]);
  });
});
