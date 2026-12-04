import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_ACCESS_IN_USE_TEXT } from "@shared/claudeAccess";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountDir,
  accountRef,
  bridge,
  type FakeClient,
  fakeClient,
  fakeStore,
} from "../../../tests/helpers/claudeAuthClient";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { readClaudeAccess } from "./claudeAccess";
import { ClaudeAuthBackend } from "./claudeAuth";
import { clearClaudeCredentialCache } from "./claudeQuota";
import { resetStoreLeasesForTest } from "./claudeStoreLease";

/**
 * Claude access an organization or the person set up for Claude Code: a
 * token command the client runs (INF-3449, the captain's "Approve and
 * build" on INF-3435's plan: Connect "with no browser sign-in", and of the
 * person's own settings, "Yes. Take the gateway address and token command
 * from the person's own Claude settings too"). The access is read by the
 * client library's own reader over a scratch Claude folder holding the
 * person's settings file; the organization's tier is the library's
 * server-managed payload, since the installed file needs administrator
 * rights to write.
 */
describe("ClaudeAuthBackend on access set up for Claude Code", () => {
  const OWN = {
    apiKeyHelper: "~/bin/gateway-token",
    env: { ANTHROPIC_BASE_URL: "https://llm-gateway.example.com" },
  };

  beforeEach(() => {
    resetStoreLeasesForTest();
    clearClaudeCredentialCache();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    clearClaudeCredentialCache();
  });

  /** The person's own settings file, where Claude Code keeps it. */
  function ownSettings(settings: Record<string, unknown>): void {
    const dir = scratchDir("infinitary-claude-access-settings-");
    writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
    vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
  }

  function backendOver(store: string, client: FakeClient, organization?: Record<string, unknown>) {
    return new ClaudeAuthBackend({
      run: client.run,
      available: () => true,
      readStore: fakeStore,
      configDir: () => store,
      access: () =>
        readClaudeAccess(
          organization
            ? (options) => resolveSettings({ ...options, serverManagedSettings: organization })
            : undefined,
        ),
    });
  }

  it("connects on the person's own token command and opens no browser", async () => {
    ownSettings(OWN);
    const client = fakeClient();
    const store = accountDir("access-own");
    const backend = backendOver(store, client);
    const relay = bridge();

    await backend.login({
      ...accountRef(accountDir("access-own-vault")),
      type: "oauth",
      bridge: relay,
    });

    expect(client.calls, "the client was asked to sign in").toEqual([]);
    expect(relay.notices.map((notice) => notice.message)).toEqual([
      CLAUDE_ACCESS_IN_USE_TEXT["claude-settings"],
    ]);
    const health = await backend.health(accountRef(store));
    expect(health).toMatchObject({
      state: "healthy",
      authType: "api_key",
      access: "claude-settings",
    });
    expect(health.identity, "a token command has no plan").toBeUndefined();
    expect((await backend.status(accountRef(store))).connected).toBe(true);
  });

  it("checks the access again on the row's Try again, never with a browser sign-in", async () => {
    ownSettings(OWN);
    const client = fakeClient();
    const store = accountDir("access-again");
    const backend = backendOver(store, client);

    await backend.login({
      ...accountRef(accountDir("access-again-vault")),
      type: "oauth",
      bridge: bridge(),
      again: true,
    });

    expect(client.calls.some((call) => call.args[1] === "login")).toBe(false);
  });

  it("serves the organization's access ahead of a subscription in the store", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-access-none-"));
    const client = fakeClient({ identity: { email: "kun@example.com", plan: "max" } });
    const store = accountDir("access-org");
    const backend = backendOver(store, client, { apiKeyHelper: "/opt/corp/bin/claude-token" });
    writeFileSync(join(store, "credential"), "a-subscription-login");

    const health = await backend.health(accountRef(store));

    expect(health).toMatchObject({ state: "healthy", authType: "api_key", access: "organization" });
    expect(health.stamp?.login).toMatch(/^access:/);
  });

  it("leaves a refused token command to the client, which runs it again itself", async () => {
    ownSettings(OWN);
    const client = fakeClient();
    const store = accountDir("access-renew");
    const backend = backendOver(store, client);

    expect(await backend.renew(accountRef(store), "vendor_rejected")).toEqual({
      outcome: "unsupported",
    });
    expect(client.calls).toEqual([]);
  });

  it("reads the subscription as before when no token command is set", async () => {
    ownSettings({ model: "opus" });
    const client = fakeClient({ identity: { email: "kun@example.com", plan: "max" } });
    const store = accountDir("access-none");
    const backend = backendOver(store, client);
    writeFileSync(join(store, "credential"), "a-subscription-login");

    const health = await backend.health(accountRef(store));

    expect(health.state).toBe("healthy");
    expect(health.authType).toBe("oauth");
    expect(health.access).toBeUndefined();
  });

  const SETUP_TOKEN = "sk-ant-oat01-setup-token-not-a-real-token-0123456789";

  function backendWithToken(
    store: string,
    client: FakeClient,
    token: () => Promise<string | undefined>,
    organization?: Record<string, unknown>,
  ) {
    return new ClaudeAuthBackend({
      run: client.run,
      available: () => true,
      readStore: fakeStore,
      configDir: () => store,
      access: () =>
        readClaudeAccess(
          organization
            ? (options) => resolveSettings({ ...options, serverManagedSettings: organization })
            : undefined,
        ),
      setupToken: token,
    });
  }

  it("connects on a setup token with no browser, and says so without ever holding its value", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-access-none-"));
    const client = fakeClient();
    const store = accountDir("access-setup-token");
    const backend = backendWithToken(store, client, async () => SETUP_TOKEN);
    const relay = bridge();

    await backend.login({
      ...accountRef(accountDir("access-setup-token-vault")),
      type: "oauth",
      bridge: relay,
    });

    expect(client.calls, "the client was not asked to sign in").toEqual([]);
    expect(relay.notices.map((notice) => notice.message)).toEqual([
      CLAUDE_ACCESS_IN_USE_TEXT["setup-token"],
    ]);
    const health = await backend.health(accountRef(store));
    expect(health).toMatchObject({ state: "healthy", authType: "api_key", access: "setup-token" });
    expect(health.stamp?.login).toMatch(/^access:[0-9a-f]{16}$/);
    expect(JSON.stringify(health), "nothing of the token is in what health says").not.toContain(
      SETUP_TOKEN.slice(12, 30),
    );
    expect((await backend.status(accountRef(store))).connected).toBe(true);
  });

  it("reads a replaced setup token as another login, so a refusal of the old one ends", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-access-none-"));
    const store = accountDir("access-setup-token-swap");
    let token = SETUP_TOKEN;
    const backend = backendWithToken(store, fakeClient(), async () => token);

    const before = (await backend.health(accountRef(store))).stamp?.login;
    token = "sk-ant-oat01-a-replacement-token-not-real-9876543210";
    const after = (await backend.health(accountRef(store))).stamp?.login;

    expect(before).toMatch(/^access:/);
    expect(after).toMatch(/^access:/);
    expect(after).not.toBe(before);
  });

  it("keeps the organization's access, and the person's own token command, ahead of a setup token", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-access-none-"));
    const store = accountDir("access-setup-token-org");
    const organization = backendWithToken(store, fakeClient(), async () => SETUP_TOKEN, {
      apiKeyHelper: "/opt/corp/bin/claude-token",
    });
    expect(await organization.health(accountRef(store))).toMatchObject({
      access: "organization",
    });

    ownSettings(OWN);
    const own = backendWithToken(store, fakeClient(), async () => SETUP_TOKEN);
    expect(await own.health(accountRef(store))).toMatchObject({ access: "claude-settings" });
  });

  it("reads the subscription as before when the program gives no token", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-access-none-"));
    const client = fakeClient({ identity: { email: "kun@example.com", plan: "max" } });
    const store = accountDir("access-setup-token-none");
    writeFileSync(join(store, "credential"), "a-subscription-login");

    for (const token of [async () => undefined, async () => Promise.reject(new Error("gone"))]) {
      const health = await backendWithToken(store, client, token).health(accountRef(store));
      expect(health).toMatchObject({ state: "healthy", authType: "oauth" });
      expect(health.access).toBeUndefined();
    }
  });
});
