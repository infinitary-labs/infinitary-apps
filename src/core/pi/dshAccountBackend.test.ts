import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { buildProviderViews } from "../accounts/providerViews";
import { DshAccountBackend } from "./dshAccountBackend";

describe("DshAccountBackend", () => {
  it("lists DeepSeek Harness as a subscription target once its profile serves models", () => {
    const backend = new DshAccountBackend(undefined, () => true);
    const views = buildProviderViews({
      piProviders: () => [],
      backends: new Map([["dsh", backend]]),
      accounts: () => [],
    });
    const row = views.find((view) => view.id === "dsh");
    expect(row).toMatchObject({
      name: "DeepSeek Harness",
      authTypes: [],
      unavailable: {
        note: m.accountsDshOwnSignInNote(),
        detail: m.accountsDshOwnSignInDetail(),
      },
    });
  });

  it("names why the row cannot serve when no DSH profile has a model route", () => {
    const backend = new DshAccountBackend(
      async () => [],
      () => false,
    );
    expect(backend.unavailable()).toEqual({
      note: "DeepSeek Harness is not configured here.",
      detail:
        "Set up a DSH profile with a model provider (for example in DSH Settings), then reopen Infinitary.",
    });
  });
});
