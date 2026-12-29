import { describe, expect, it } from "vitest";
import {
  COMMAND_CODE_MODELS_URL,
  commandCodeListReader,
  parseCommandCodeModelList,
} from "./commandCodeLists";

const BODY = {
  object: "list",
  data: [
    { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context_length: 1_000_000 },
    { id: "minimax/minimax-m4", context_length: 1_000_000 },
  ],
};

describe("Command Code's model list", () => {
  it("reads the Provider API's data rows with their ids and names", () => {
    expect(parseCommandCodeModelList(BODY)).toEqual([
      { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
      { id: "minimax/minimax-m4" },
    ]);
  });

  it("refuses a shape without a data array of named ids", () => {
    expect(parseCommandCodeModelList({ data: [{ name: "No id" }] })).toBeUndefined();
    expect(parseCommandCodeModelList({})).toBeUndefined();
    expect(parseCommandCodeModelList(null)).toBeUndefined();
  });

  it("reads the list with the account's Studio key and keeps the account's own list on failure", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const reader = commandCodeListReader({
      resolveAuth: async () => ({ apiKey: "sk-studio", usingOAuth: false }),
      http: async (url, init) => {
        calls.push({ url, headers: init.headers as Record<string, string> });
        return { status: 200, json: BODY };
      },
    });
    expect(await reader({ accountId: "acct_1", providerId: "command-code" } as never)).toEqual({
      status: "ok",
      models: [
        { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
        { id: "minimax/minimax-m4" },
      ],
    });
    expect(calls).toEqual([
      {
        url: COMMAND_CODE_MODELS_URL,
        headers: { Accept: "application/json", Authorization: "Bearer sk-studio" },
      },
    ]);
  });

  it("reports a rejected Studio key as signed out, never as an empty list", async () => {
    const reader = commandCodeListReader({
      resolveAuth: async () => ({ apiKey: "sk-wrong", usingOAuth: false }),
      http: async () => ({ status: 401, json: { error: { code: "authentication_error" } } }),
    });
    expect(await reader({ accountId: "acct_1", providerId: "command-code" } as never)).toEqual({
      status: "failed",
      reason: "signed_out",
      detail: "HTTP 401",
    });
  });
});
