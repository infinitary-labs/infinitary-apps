import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { HERE } from "@shared/deviceNames";
import type { AuthNotice, AuthPromptView } from "@shared/providers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type AccountBackend, statusFromHealth } from "../accounts/accountBackend";
import { appPathsFor } from "../paths";
import type { AuthInteractionBridge } from "./piAuth";

/**
 * The vault runs against a fake ModelRuntime keyed by authPath: login
 * writes a marker credential file (as Pi would), logout deletes it, and
 * status reads it - so the isolation and lifecycle guarantees are asserted
 * against the real directory tree.
 */

type FakeRuntime = {
  authPath: string;
  login: ReturnType<typeof vi.fn>;
  logout: ReturnType<typeof vi.fn>;
  hasConfiguredAuth: (providerId: string) => boolean;
  isUsingOAuth: () => boolean;
  getAuth: ReturnType<typeof vi.fn>;
  getAvailableSnapshot: () => { provider: string; id: string }[];
  getModel: () => undefined;
  getModels: () => [];
  getProvider: () => undefined;
  registerNativeProvider: () => void;
};

const fakes = vi.hoisted(() => ({
  runtimes: [] as { authPath: string; runtime: FakeRuntime; getAuth: FakeRuntime["getAuth"] }[],
  failNextCreate: { value: false },
  failNextLogin: { value: false },
}));

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  // Pi's own read of a stored credential, as the Copilot meter uses it.
  readStoredCredential: (await importOriginal<typeof import("@earendil-works/pi-coding-agent")>())
    .readStoredCredential,
  ModelRuntime: {
    create: vi.fn(async (options: { authPath: string; modelsPath: string }) => {
      if (fakes.failNextCreate.value) {
        fakes.failNextCreate.value = false;
        throw new Error("runtime create failed");
      }
      const runtime: FakeRuntime = {
        authPath: options.authPath,
        login: vi.fn(async (providerId: string) => {
          if (fakes.failNextLogin.value) {
            fakes.failNextLogin.value = false;
            throw new Error("Sign in cancelled");
          }
          writeFileSync(options.authPath, JSON.stringify({ [providerId]: { type: "oauth" } }));
        }),
        logout: vi.fn(async () => {}),
        hasConfiguredAuth: () => existsSync(options.authPath),
        isUsingOAuth: () => true,
        getAuth: vi.fn(async () => ({ auth: { apiKey: "resolved-token" } })),
        getAvailableSnapshot: () => [
          { provider: "openai-codex", id: "gpt-5.5" },
          { provider: "anthropic", id: "claude-opus-5" },
        ],
        getModel: () => undefined,
        getModels: () => [],
        getProvider: () => undefined,
        registerNativeProvider: () => {},
      };
      // Keep the upstream mock before the app wraps getAuth with its routing guard.
      fakes.runtimes.push({ authPath: options.authPath, runtime, getAuth: runtime.getAuth });
      return runtime;
    }),
  },
}));

const { AccountVault } = await import("./accountVault");

function bridge(): AuthInteractionBridge & { notices: AuthNotice[]; prompts: AuthPromptView[] } {
  const notices: AuthNotice[] = [];
  const prompts: AuthPromptView[] = [];
  return {
    notices,
    prompts,
    prompt: async (prompt) => {
      prompts.push(prompt);
      return "answer";
    },
    notify: (notice) => {
      notices.push(notice);
    },
    openExternal: async () => {},
  };
}

function freshPaths() {
  return appPathsFor(scratchDir("infinitary-vault-"));
}

beforeEach(() => {
  fakes.runtimes.length = 0;
  fakes.failNextCreate.value = false;
});

/**
 * The terminal's Claude folder, nested so each Claude account's own folder,
 * which goes beside it, lands inside the scratch directory and is removed
 * with it.
 */
function _claudeTerminalFolder(): string {
  const dir = join(scratchDir("infinitary-claude-default-"), ".claude");
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

describe("an Antigravity account on the program's one login", () => {
  /**
   * Intent: INF-3776's approved plan - a Google AI plan signs in through the
   * installed Antigravity, which keeps one sign-in for the whole user, and a
   * session that meets that sign-in signed out withholds the account until
   * the row's Sign in runs the program's own login again. The backend here
   * stands in for the program's login, which the backend's own tests run.
   */
  function antigravityVault(paths = freshPaths()) {
    let logins = 0;
    let holdLogin: Promise<void> | undefined;
    const backend: AccountBackend = {
      id: "antigravity",
      authTypes: () => ["oauth"],
      login: async () => {
        logins += 1;
        await holdLogin;
      },
      logout: async () => ({ login: "kept" }),
      health: async () => ({ state: "healthy", authType: "oauth" }),
      renew: async () => ({ outcome: "unsupported" }),
      status: async () => statusFromHealth({ state: "healthy", authType: "oauth" }),
      binding: () => ({ via: "antigravity-login" }),
    };
    const vault = AccountVault.create(paths, { backends: [backend] });
    return {
      vault,
      logins: () => logins,
      hold: (until: Promise<void>) => {
        holdLogin = until;
      },
    };
  }

  it("loads an account saved before Antigravity was removed, as it was saved", async () => {
    // INF-7957's approved plan: take google-antigravity out of the retired
    // providers "so saved accounts come back", with no migration.
    const paths = freshPaths();
    mkdirSync(paths.accountsDir, { recursive: true });
    const saved = {
      id: "acct_agy_saved",
      providerId: ANTIGRAVITY_PROVIDER_ID,
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: 3,
    };
    writeFileSync(
      join(paths.accountsDir, "registry.json"),
      JSON.stringify({ version: 1, accounts: [saved], pins: {} }),
    );
    const world = antigravityVault(paths);
    expect(world.vault.list(ANTIGRAVITY_PROVIDER_ID)).toEqual([
      expect.objectContaining({ id: "acct_agy_saved", label: "Personal", enabled: true }),
    ]);
    expect((await world.vault.views()).map((view) => [view.id, view.providerId])).toEqual([
      ["acct_agy_saved", ANTIGRAVITY_PROVIDER_ID],
    ]);
  });

  it("keeps one account, and one sign-in at a time", async () => {
    const world = antigravityVault();
    let release: () => void = () => {};
    world.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const adding = world.vault.add(ANTIGRAVITY_PROVIDER_ID, "oauth", bridge());
    await vi.waitFor(() => expect(world.logins()).toBe(1));
    await expect(world.vault.add(ANTIGRAVITY_PROVIDER_ID, "oauth", bridge())).rejects.toThrow(
      `An Antigravity sign-in is already in progress on ${HERE.this}.`,
    );
    release();
    const account = await adding;
    expect(account.providerId).toBe(ANTIGRAVITY_PROVIDER_ID);
    await expect(world.vault.add(ANTIGRAVITY_PROVIDER_ID, "oauth", bridge())).rejects.toThrow(
      `Antigravity uses the login already on ${HERE.this}.`,
    );
    expect(world.logins()).toBe(1);
    expect(world.vault.list(ANTIGRAVITY_PROVIDER_ID)).toHaveLength(1);
  });

  it("withholds a signed-out account until its Sign in runs the program's login again", async () => {
    const world = antigravityVault();
    const account = await world.vault.add(ANTIGRAVITY_PROVIDER_ID, "oauth", bridge());

    world.vault.noteCutOff(account.id, { class: "signed_out" });
    expect(world.vault.servesSync(account.id)).toBe(false);

    await world.vault.signIn(account.id, bridge());
    expect(world.logins()).toBe(2);
    expect(world.vault.cutOff(account.id)).toBeUndefined();
    expect(world.vault.servesSync(account.id)).toBe(true);
  });
});
