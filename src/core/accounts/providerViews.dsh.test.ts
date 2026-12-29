import { describe, expect, it } from "vitest";
import type { AccountBackend } from "./accountBackend";
import { buildProviderViews } from "./providerViews";

describe("buildProviderViews with DeepSeek Harness", () => {
  it("lists the DSH row when its backend has a way in or a reason why not", () => {
    const dsh = {
      id: "dsh",
      authTypes: () => [],
      unavailable: () => ({ note: "not configured", detail: "configure DSH" }),
    } as unknown as AccountBackend;
    const views = buildProviderViews({
      piProviders: () => [],
      backends: new Map([["dsh", dsh]]),
      accounts: () => [],
    });
    expect(views).toEqual([
      {
        id: "dsh",
        name: "DeepSeek Harness",
        tier: "key",
        authTypes: [],
        unavailable: { note: "not configured", detail: "configure DSH" },
        connected: false,
        billedPerToken: false,
      },
    ]);
  });
});
