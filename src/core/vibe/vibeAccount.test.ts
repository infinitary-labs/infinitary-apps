import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuthNotice } from "@shared/providers";
import { MISTRAL_VIBE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AccountVault } from "../pi/accountVault";
import type { AuthInteractionBridge } from "../pi/piAuth";
import { vibeHomePath } from "./vibeAccountBackend";
import { type monthlyBudgetWindows, VibeHome } from "./vibeHome";

/**
 * Intent: INA-6 asks for Mistral Vibe as a crewmate-only Pi subscription with
 * a per-account private VIBE_HOME, delegated browser sign-in over ACP, logout,
 * health from `_auth/status`, and plan/monthly budget from `_account/read`
 * without a model prompt. The fake ACP process stands in for vibe-acp.
 */

const FAKE = join(import.meta.dirname, "fixtures", "fakeAgent.mjs");

function fakeBin(dir: string): string {
  const bin = join(dir, "vibe-acp");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  chmodSync(bin, 0o755);
  return bin;
}

async function waitForReport(
  root: string,
  predicate: (report: { methods?: string[]; prompts?: unknown[] }) => boolean,
  timeoutMs = 2_000,
): Promise<{ methods?: string[]; prompts?: unknown[] } | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const name of readdirSync(root)) {
      if (!name.startsWith("report-") || !name.endsWith(".json")) continue;
      try {
        const report = JSON.parse(readFileSync(join(root, name), "utf8")) as {
          methods?: string[];
          prompts?: unknown[];
        };
        if (predicate(report)) return report;
      } catch {
        // The fake agent writes its report as it exits; retry incomplete files.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return undefined;
}

function bridge(): AuthInteractionBridge & {
  notices: AuthNotice[];
  opened: string[];
} {
  const notices: AuthNotice[] = [];
  const opened: string[] = [];
  return {
    notices,
    opened,
    prompt: async () => "",
    notify: (notice) => notices.push(notice),
    openExternal: async (url) => {
      opened.push(url);
    },
  };
}

function fixtureFile(dir: string, signedIn: boolean, usage = 41.6): string {
  const path = join(dir, "vibe-account.json");
  writeFileSync(
    path,
    JSON.stringify({
      authStatus: {
        authenticated: signedIn,
        authState: signedIn ? "authenticated" : "signed_out",
        signOutAvailable: signedIn,
      },
      ...(signedIn
        ? {
            identity: {
              id: "vibe-user-1",
              email: "crew@example.test",
              firstName: "Mist",
              lastName: "Ral",
              workspace: { id: "w1", name: "Crew" },
            },
            account: {
              status: "active",
              plan: { kind: "pro", name: "Pro", title: "Mistral Pro" },
              budget: {
                usagePercentage: usage,
                resetAt: "2030-01-01T00:00:00.000Z",
                paygEnabled: true,
              },
            },
          }
        : {}),
    }),
  );
  return path;
}

describe("Mistral Vibe account backend", () => {
  it("adds through delegated browser auth and reports health and plan without exposing identity fields", async () => {
    const root = scratchDir("infinitary-vibe-account-");
    const accountsDir = join(root, "accounts");
    const accountFile = fixtureFile(root, true);
    const bin = fakeBin(root);
    let catalogRefreshes = 0;
    const home = new VibeHome({
      env: () => ({ VIBE_ACP_BIN: bin }),
      args: ["--account-file", accountFile, "--report", join(root, "report-{pid}.json")],
      onCatalogRefreshed: () => {
        catalogRefreshes += 1;
      },
    });
    const backend = home.backend;
    const vault = AccountVault.create(
      { accountsDir },
      {
        backends: [backend],
        now: () => Date.parse("2029-02-01T00:00:00.000Z"),
      },
    );
    const pushed = new Map<string, ReturnType<typeof monthlyBudgetWindows>>();
    const cutOffs = new Map<string, unknown>();
    home.connect(
      vault,
      {
        replace: (id, windows) => pushed.set(id, [...windows]),
        forget: (id) => pushed.delete(id),
      },
      { refresh: async () => undefined },
      (id, cutOff) => cutOffs.set(id, cutOff),
      accountsDir,
    );
    const b = bridge();
    const added = await vault.add(MISTRAL_VIBE_PROVIDER_ID, "oauth", b);
    expect(b.opened).toEqual(["https://console.mistral.ai/sign-in?attempt=fake-attempt-1"]);
    expect(b.notices.some((n) => n.kind === "auth_url" && n.url === b.opened[0])).toBe(true);
    expect(added.label).toBe("Personal");
    const loginReport = await waitForReport(root, (entry) =>
      (entry.methods ?? []).includes("authenticate"),
    );
    expect(loginReport?.methods).toEqual(expect.arrayContaining(["authenticate"]));

    const status = await vault.status(added.id, { refresh: true });
    expect(status.connected).toBe(true);
    expect(status.authType).toBe("oauth");
    expect(status.identity).toEqual({ plan: "Mistral Pro" });
    expect(
      statSync(vibeHomePath(join(accountsDir, MISTRAL_VIBE_PROVIDER_ID, added.id))).mode & 0o777,
    ).toBe(0o700);

    const att = await home.readUsage(added.id);
    expect(att?.account?.budget?.usagePercentage).toBe(41.6);
    const windows = pushed.get(added.id) ?? [];
    expect(windows).toHaveLength(1);
    expect(windows[0]?.utilization).toBeCloseTo(0.416);
    expect(windows[0]?.resetsAt).toBe(Date.parse("2030-01-01T00:00:00.000Z"));

    // Health/usage and discovery never send a model prompt; the probe read
    // status, identity and account without a prompt, using identity only to
    // fingerprint scope and surfacing nothing from it.
    const readReport = await waitForReport(root, (entry) =>
      (entry.methods ?? []).includes("_account/read"),
    );
    expect(readReport?.prompts).toEqual([]);
    expect(readReport?.methods).toEqual(
      expect.arrayContaining(["_auth/status", "_identity/read", "_account/read"]),
    );
    expect(
      await home.backend.refreshCatalog(
        { accountId: added.id, providerId: MISTRAL_VIBE_PROVIDER_ID },
        { force: true },
      ),
    ).toBe(true);
    expect(await home.backend.catalogDate({ accountId: added.id })).toEqual(expect.any(Number));
    expect(catalogRefreshes).toBeGreaterThan(0);
    expect(
      home.backend
        .settledRuntime(added.id)
        ?.getAvailableSnapshot()
        .map((model) => model.id),
    ).toEqual(["fake-one", "fake-two"]);
  });

  it("reflects signed-out _auth/status as unsigned health and a signed_out cut-off", async () => {
    const root = scratchDir("infinitary-vibe-signedout-");
    const accountsDir = join(root, "accounts");
    const accountFile = fixtureFile(root, true);
    const bin = fakeBin(root);
    const home = new VibeHome({
      env: () => ({ VIBE_ACP_BIN: bin }),
      args: ["--account-file", accountFile],
    });
    const backend = home.backend;
    const pushed = new Map<string, unknown>();
    const cutOffs = new Map<string, unknown>();
    const vault = AccountVault.create({ accountsDir }, { backends: [backend] });
    home.connect(
      vault,
      {
        replace: (id, windows) => pushed.set(id, [...windows]),
        forget: (id) => pushed.delete(id),
      },
      { refresh: async () => undefined },
      (id, cutOff) => {
        cutOffs.set(id, cutOff);
        vault.noteCutOff(id, cutOff);
      },
      accountsDir,
    );
    const added = await vault.add(MISTRAL_VIBE_PROVIDER_ID, "oauth", bridge());
    fixtureFile(root, false);
    await vault.status(added.id, { refresh: true });
    expect((await home.readUsage(added.id))?.authStatus?.authenticated).toBe(false);
    expect(pushed.has(added.id)).toBe(false);
    expect(cutOffs.get(added.id)).toEqual({ class: "signed_out" });
    expect(vault.cutOff(added.id)?.class).toBe("signed_out");
  });

  it("logs out best-effort and removes the account folder and private home", async () => {
    const root = scratchDir("infinitary-vibe-remove-");
    const accountsDir = join(root, "accounts");
    const accountFile = fixtureFile(root, true);
    const home = new VibeHome({
      env: () => ({ VIBE_ACP_BIN: fakeBin(root) }),
      args: ["--account-file", accountFile, "--report", join(root, "report-{pid}.json")],
    });
    const backend = home.backend;
    const vault = AccountVault.create({ accountsDir }, { backends: [backend] });
    const added = await vault.add(MISTRAL_VIBE_PROVIDER_ID, "oauth", bridge());
    const dir = join(accountsDir, MISTRAL_VIBE_PROVIDER_ID, added.id);
    expect(existsSync(vibeHomePath(dir))).toBe(true);
    await vault.remove(added.id);
    expect(existsSync(dir)).toBe(false);
    const logoutReport = await waitForReport(root, (entry) =>
      (entry.methods ?? []).includes("logout"),
    );
    expect(logoutReport?.methods).toEqual(expect.arrayContaining(["initialize", "logout"]));
  });
});
