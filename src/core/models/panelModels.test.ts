import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountView } from "@shared/accounts";
import { personalManifestSchema } from "@shared/personal/manifest";
import { CLAUDE_PROVIDER_ID, CODEX_PROVIDER_ID } from "@shared/providers";
import { expect, it } from "vitest";
import { lookFor } from "../connection/cardCompatibility";
import { unreadLook } from "../connection/viewHello";
import { CATALOG_REFRESH_EVERY_MS } from "./accountStore";
import { panelModels } from "./panelModels";
import { parseCodexModelList } from "./piAccountLists";
import { ServedModels } from "./servedModels";

// #3675: use the account's own catalog, never its provider's union or a quota window's age.
it("distinguishes a current empty list, stale access, a failed read and a fallback without identifying sign-ins", async () => {
  const at = Date.parse("2026-12-11T18:00:00Z");
  const account = (id: string, providerId: string, label: string): AccountView => ({
    id,
    providerId,
    label,
    kind: "subscription_oauth",
    enabled: true,
    connected: true,
    pinned: false,
    createdAt: at,
  });
  const accounts: AccountView[] = [
    account("acct-work", CODEX_PROVIDER_ID, "Work"),
    account("acct-home", CODEX_PROVIDER_ID, "Home"),
    { ...account("acct-claude", CLAUDE_PROVIDER_ID, "sam@example.com"), claudeLogin: "terminal" },
    { ...account("acct-router", "openrouter", "Team"), kind: "api_key" },
    {
      ...account("acct-api", "fm-custom-0123456789abcdef", "Team gateway"),
      kind: "api_key",
      modelHolds: [{ model: "gpt-5.5", since: at, resetsAt: at + 60_000 }],
    },
    {
      ...account("acct-company", CLAUDE_PROVIDER_ID, "Claude Code access"),
      access: "organization",
    },
    // #3776: warm-up skips paused accounts, so an unread Claude row has no billing evidence.
    { ...account("acct-paused", CLAUDE_PROVIDER_ID, "lee@example.com"), enabled: false },
  ];
  const offered = parseCodexModelList(
    JSON.parse(readFileSync(join(__dirname, "fixtures", "codexCatalogVisibility.json"), "utf8")),
  );
  if (!offered) throw new Error("Unrecognized Codex visibility fixture");
  const served = new ServedModels({
    accounts: () =>
      accounts
        .filter((a) => a.enabled)
        .map(({ id, providerId }) => ({ accountId: id, providerId })),
    readers: {
      [CODEX_PROVIDER_ID]: async ({ accountId }) => ({
        status: "ok",
        models: accountId === "acct-work" ? offered : offered.filter((model) => model.hidden),
      }),
      [CLAUDE_PROVIDER_ID]: async () => ({ status: "failed", reason: "timeout" }),
    },
    now: () => at,
  });
  const vault = {
    viewsNow: () => accounts,
    servesSync: () => true,
    availableModelsByAccount: () =>
      accounts.map(({ id, providerId, label }) => ({
        accountId: id,
        accountLabel: label,
        providerId,
        models: (providerId === CODEX_PROVIDER_ID
          ? ["gpt-6.3-astra", "codex-auto-review"]
          : id === "acct-api"
            ? ["gpt-6.3-astra", "gpt-5.5"]
            : ["anthropic/claude-sonnet-4.6"]
        ).map((id) => ({ id, provider: providerId })),
      })),
  };
  let catalogFailed = false;
  const pi = {
    catalogCheck: (id: string) =>
      id === "acct-api"
        ? { failed: false, checkedAt: at - 1000 }
        : { failed: catalogFailed && (id === "acct-work" || id === "acct-router") },
  };
  const read = (now: number) => panelModels(vault, served, { offerRead: () => undefined }, pi, now);
  expect(read(at)[0]).toMatchObject({ status: "unavailable" });
  await served.refreshAll();
  expect(read(at)).toEqual([
    {
      provider: "codex",
      accountLabel: "Work",
      billing: "subscription",
      status: "current",
      readAt: at,
      models: ["gpt-6.3-astra"],
    },
    {
      provider: "codex",
      accountLabel: "Home",
      billing: "subscription",
      status: "current",
      readAt: at,
      models: [],
    },
    { provider: "claude", accountLabel: "Account 1", billing: "subscription", status: "failed" },
    {
      provider: "openrouter",
      accountLabel: "Team",
      billing: "pay_per_use",
      status: "fallback",
      models: ["anthropic/claude-sonnet-4.6"],
    },
    {
      provider: "custom",
      accountLabel: "Team gateway",
      billing: "pay_per_use",
      status: "current",
      readAt: at - 1000,
      models: ["gpt-6.3-astra"],
    },
    { provider: "claude", accountLabel: "Account 2", status: "failed" },
    { provider: "claude", accountLabel: "Account 3", status: "unavailable" },
  ]);
  // #3776: a scheduled Pi refresh can fail even as the account's own list succeeds.
  catalogFailed = true;
  const checked = read(at);
  expect(checked[0]).toMatchObject({ status: "current", models: ["gpt-6.3-astra"] });
  expect(checked[3]).toMatchObject({ status: "failed" });
  const later = read(at + CATALOG_REFRESH_EVERY_MS);
  // Custom connections are checked on save, not by the scheduled refresh.
  expect(later[4]).toMatchObject({ status: "current", readAt: at - 1000 });
  expect(later[0]).toMatchObject({
    status: "stale",
    readAt: at,
    models: ["gpt-6.3-astra"],
  });
});

// #3675: adding a panel read must not make an older view reject its other panels.
it("serves a model panel only to a view that can read it", () => {
  const panel = personalManifestSchema.parse({
    title: "Models",
    placement: { x: "left", y: "top" },
    reads: ["models.catalog"],
  });
  const quota = { reads: ["quota.snapshot"] };
  const snapshot = { extensions: [quota, panel], drafts: [panel] };
  const shown = (changes: string[]) =>
    lookFor(
      "inf:plugins:personal:list",
      snapshot,
      unreadLook({ protocolVersion: "16.0.0", changes }),
    );
  expect(shown(["settings-current"])).toEqual({ extensions: [quota], drafts: [] });
  expect(shown(["panel-models"])).toEqual(snapshot);
});
