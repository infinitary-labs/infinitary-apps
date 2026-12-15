import type { AccountView } from "@shared/accounts";
import { describe, expect, it } from "vitest";
import { daybreakItem } from "./daybreakSetting";

const account: AccountView = {
  id: "acct_work",
  providerId: "openai-codex",
  kind: "subscription_oauth",
  label: "Work",
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1_796_888_400_000,
};

// The account opt-in is a saved request preference, never an entitlement or response confirmation.
describe("Daybreak account setting", () => {
  it("shows the saved off/on choice and explains that off leaves provider selection unchanged", () => {
    expect(
      daybreakItem(
        { ...account, daybreak: { available: true, enabled: false } },
        () => {},
        "This computer",
      ),
    ).toMatchObject({
      id: "daybreak-blue",
      label: "Daybreak Blue",
      checked: false,
      detail:
        "Request Daybreak Blue for eligible sessions on this account. Each response needs its own provider confirmation. Off leaves the provider’s normal selection unchanged.",
    });
    expect(
      daybreakItem(
        { ...account, daybreak: { available: true, enabled: true } },
        () => {},
        "This computer",
      ),
    ).toMatchObject({ checked: true });
  });

  it("names an older account owner's required update instead of offering a writable switch", () => {
    expect(daybreakItem(account, () => {}, "Worker")).toMatchObject({
      checked: false,
      disabled: true,
      detail: "Worker needs an update to change Daybreak Blue settings.",
    });
    expect(
      daybreakItem(
        { ...account, daybreak: { available: true, enabled: false } },
        () => {},
        "Worker",
        "Worker needs an update to change Daybreak Blue settings.",
      ),
    ).toMatchObject({ disabled: true });
  });

  it("offers eligible direct connections without exposing the switch for unsupported accounts", () => {
    const direct: AccountView = {
      ...account,
      providerId: "fm-custom-0123456789abcdef",
      kind: "api_key",
      daybreak: { available: true, enabled: false },
    };
    expect(daybreakItem(direct, () => {}, "This computer")).toMatchObject({ checked: false });
    expect(
      daybreakItem(
        { ...direct, daybreak: { available: false, enabled: false } },
        () => {},
        "This computer",
      ),
    ).toBeNull();
    expect(
      daybreakItem({ ...account, providerId: "anthropic" }, () => {}, "This computer"),
    ).toBeNull();
  });

  it("shows an update explanation for a legacy direct route but not a compatible gateway", () => {
    const legacy: AccountView = {
      ...account,
      providerId: "fm-custom-0123456789abcdef",
      kind: "api_key",
    };
    expect(
      daybreakItem(legacy, () => {}, "Worker", undefined, {
        api: "openai-responses",
        url: "https://api.openai.com/v1",
      }),
    ).toMatchObject({
      checked: false,
      disabled: true,
      detail: "Worker needs an update to change Daybreak Blue settings.",
    });
    expect(
      daybreakItem(legacy, () => {}, "Worker", undefined, {
        api: "openai-responses",
        url: "https://openrouter.ai/api/v1",
      }),
    ).toBeNull();
  });

  it("leaves a retained opt-in removable after its connection loses support", () => {
    const item = daybreakItem(
      {
        ...account,
        providerId: "fm-custom-0123456789abcdef",
        kind: "api_key",
        daybreak: { available: false, enabled: true },
      },
      () => {},
      "This computer",
    );
    expect(item).toMatchObject({ checked: true });
    expect(item).not.toHaveProperty("disabled", true);
  });
});
