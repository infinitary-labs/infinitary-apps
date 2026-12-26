import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { MISTRAL_VIBE_PROVIDER_ID } from "@shared/providers";
import type { QuotaProviderView, QuotaSnapshotView } from "@shared/quota";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AccountVault } from "../pi/accountVault";
import type { AuthInteractionBridge } from "../pi/piAuth";
import type { VibeAttestation } from "../vibe/account";
import { budgetLeftPercent, monthlyBudgetWindows, VibeHome } from "../vibe/vibeHome";
import { PushedQuotaStore, pushedProviderViews, withRejectedReadings } from "./pushedQuota";

/**
 * Intent: INA-6 maps Mistral Vibe's monthly budget from `_account/read` into
 * one pushed quota window: percentRemaining = 100 - usagePercentage,
 * exhausted rejected until reset regardless of paygEnabled, reading recorded
 * through vault.noteReading, signed-out typed cut-off, and an unsupported or
 * budgetless answer shows no budget rather than zero.
 */

const FAKE = join(import.meta.dirname, "../vibe/fixtures/fakeAgent.mjs");
const RESET = "2030-01-01T00:00:00.000Z";
const RESET_MS = Date.parse(RESET);

function scratch(prefix: string): string {
  return scratchDir(prefix);
}

function fakeBin(dir: string): string {
  const bin = join(dir, "vibe-acp");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  chmodSync(bin, 0o755);
  return bin;
}

function attestation(input: {
  usage?: number;
  resetAt?: string | null;
  paygEnabled?: boolean;
  budget?: false;
}): VibeAttestation {
  return {
    supported: true,
    authStatus: { authenticated: true, authState: "authenticated" },
    account: {
      status: "active",
      plan: { kind: "pro", name: "Pro", title: "Mistral Pro" },
      ...(input.budget === false
        ? {}
        : {
            budget: {
              usagePercentage: input.usage ?? 0,
              ...(input.resetAt !== undefined ? { resetAt: input.resetAt } : { resetAt: RESET }),
              ...(input.paygEnabled !== undefined ? { paygEnabled: input.paygEnabled } : {}),
            },
          }),
    },
    checkedAt: 0,
  } as VibeAttestation;
}

function writeAccountFixture(
  dir: string,
  input: { usage?: number; budget?: boolean; signedOut?: boolean } = {},
): string {
  const path = join(dir, "vibe-account.json");
  const signedOut = input.signedOut === true;
  writeFileSync(
    path,
    JSON.stringify({
      authStatus: {
        authenticated: !signedOut,
        authState: signedOut ? "signed_out" : "authenticated",
        signOutAvailable: !signedOut,
      },
      ...(signedOut
        ? {}
        : {
            identity: {
              id: "vibe-user-1",
              email: "crew@example.test",
              firstName: "Mist",
              lastName: "Ral",
              workspace: { id: "w1", name: "Crew" },
            },
            account:
              input.budget === false
                ? { status: "active", plan: { kind: "pro", name: "Pro", title: "Mistral Pro" } }
                : {
                    status: "active",
                    plan: { kind: "pro", name: "Pro", title: "Mistral Pro" },
                    budget: {
                      usagePercentage: input.usage ?? 41.6,
                      resetAt: RESET,
                      paygEnabled: true,
                    },
                  },
          }),
    }),
  );
  return path;
}

function bridge(openExternal?: (url: string) => Promise<void>): AuthInteractionBridge {
  return {
    prompt: async () => "",
    notify: () => undefined,
    openExternal: openExternal ?? (async () => undefined),
  } as AuthInteractionBridge;
}

describe("Mistral Vibe usage and quota", () => {
  it("maps the monthly budget to one window with percentRemaining and reset", () => {
    const windows = monthlyBudgetWindows(attestation({ usage: 41.6 }), 1_800_000_000_000);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({
      windowId: "monthly",
      status: "allowed",
      resetsAt: RESET_MS,
      at: 1_800_000_000_000,
    });
    expect(windows[0]?.utilization).toBeCloseTo(0.416);
    expect(budgetLeftPercent(attestation({ usage: 41.6 }))).toBeCloseTo(58.4);
    expect(attestation({ usage: 41.6 }).account?.plan?.title).toBe("Mistral Pro");
    const [pushed] = pushedProviderViews(
      [{ accountId: "a1", accountLabel: "Work", quotaId: "vibe", providerLabel: "Mistral Vibe" }],
      () => windows,
      1_800_000_000_000,
    );
    expect(pushed?.windows[0]?.label).toBe(m.settingsSubscriptionsWindowMonthly());
  });

  it("marks exhaustion rejected for either paygEnabled value and clamps at zero", () => {
    for (const paygEnabled of [true, false]) {
      const exhausted = monthlyBudgetWindows(attestation({ usage: 100, paygEnabled }));
      expect(exhausted[0]).toMatchObject({
        status: "rejected",
        utilization: 1,
        resetsAt: RESET_MS,
      });
      expect(budgetLeftPercent(attestation({ usage: 100, paygEnabled }))).toBe(0);
      const half = monthlyBudgetWindows(attestation({ usage: 50, paygEnabled }));
      expect(half[0]).toMatchObject({ status: "allowed", utilization: 0.5 });
      expect(budgetLeftPercent(attestation({ usage: 50, paygEnabled }))).toBe(50);
    }
    const over = monthlyBudgetWindows(attestation({ usage: 140, paygEnabled: true }));
    expect(over[0]?.utilization).toBe(1);
    expect(budgetLeftPercent(attestation({ usage: 140, paygEnabled: true }))).toBe(0);
  });

  it("shows no budget, never zero, when no monthly budget is reported", () => {
    const noBudget = attestation({ budget: false });
    expect(monthlyBudgetWindows(noBudget)).toEqual([]);
    expect(budgetLeftPercent(noBudget)).toBeUndefined();
    const [row] = pushedProviderViews(
      [{ accountId: "a1", accountLabel: "Work", quotaId: "vibe", providerLabel: "Mistral Vibe" }],
      () => [],
      1_800_000_000_000,
    );
    expect(row?.status).toBe("ok");
    expect(row?.windows).toEqual([]);
  });

  it("records the reading through vault.noteReading and holds exhaustion until reset", async () => {
    const root = scratch("infinitary-vibe-quota-");
    const accountsDir = join(root, "accounts");
    const accountFile = writeAccountFixture(root, { usage: 100 });
    try {
      const home = new VibeHome({
        env: () => ({ VIBE_ACP_BIN: fakeBin(root) }),
        args: ["--account-file", accountFile],
      });
      const vault = AccountVault.create({ accountsDir }, { backends: [home.backend] });
      const store = new PushedQuotaStore();
      const refresh = vi.fn();
      const cutOffs: unknown[] = [];
      home.connect(vault, store, { refresh }, (_id, cutOff) => cutOffs.push(cutOff), accountsDir);
      const opened: string[] = [];
      const added = await vault.add(
        MISTRAL_VIBE_PROVIDER_ID,
        "oauth",
        bridge(async (url) => {
          opened.push(url);
        }),
      );
      expect(opened.length).toBe(1);
      expect(existsSync(join(accountsDir, MISTRAL_VIBE_PROVIDER_ID, added.id))).toBe(true);
      const noteReading = vi.spyOn(vault, "noteReading");
      refresh.mockClear();
      const read = await home.readUsage(added.id);
      expect(read?.account?.plan?.title).toBe("Mistral Pro");
      expect(noteReading).toHaveBeenCalledWith(added.id, 0);
      expect(refresh).toHaveBeenCalledWith("pushed");
      const windows = store.windowsFor(added.id);
      expect(windows).toHaveLength(1);
      expect(windows[0]).toMatchObject({
        windowId: "monthly",
        status: "rejected",
        utilization: 1,
        resetsAt: RESET_MS,
      });

      const beforeReset = RESET_MS - 60_000;
      const [pushed] = pushedProviderViews(
        [
          {
            accountId: added.id,
            accountLabel: added.label,
            quotaId: "vibe",
            providerLabel: "Mistral Vibe",
          },
        ],
        (id) => store.windowsFor(id),
        beforeReset,
      );
      expect(pushed?.windows[0]?.percentRemaining).toBe(0);
      const held = withRejectedReadings(pushed as QuotaProviderView, windows, beforeReset);
      expect(held.windows[0]).toMatchObject({
        id: "monthly",
        percentRemaining: 0,
        resetsAtMs: RESET_MS,
      });
      const afterReset = withRejectedReadings(pushed as QuotaProviderView, windows, RESET_MS + 1);
      expect(afterReset.windows).toEqual(pushed?.windows);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("presses and opens by reading the plan and budget, then answering the pushed snapshot", async () => {
    const root = scratch("infinitary-vibe-quota-open-");
    const accountsDir = join(root, "accounts");
    const accountFile = writeAccountFixture(root, { usage: 75 });
    try {
      const home = new VibeHome({
        env: () => ({ VIBE_ACP_BIN: fakeBin(root) }),
        args: ["--account-file", accountFile],
      });
      const vault = AccountVault.create({ accountsDir }, { backends: [home.backend] });
      const store = new PushedQuotaStore();
      const snapshot = {
        fetchedAt: 1,
        generatedAt: 1,
        providers: [],
      } as unknown as QuotaSnapshotView;
      const refresh = vi.fn(async () => snapshot);
      home.connect(vault, store, { latest: () => snapshot, refresh }, () => undefined, accountsDir);
      expect(await home.press()).toBe(false);
      expect(await home.opened()).toBe(snapshot);
      const added = await vault.add(MISTRAL_VIBE_PROVIDER_ID, "oauth", bridge());
      refresh.mockClear();
      expect(await home.press()).toBe(true);
      expect(refresh).toHaveBeenCalledWith("pushed");
      expect(store.windowsFor(added.id)[0]?.utilization).toBeCloseTo(0.75);
      refresh.mockClear();
      expect(await home.opened()).toBe(snapshot);
      expect(refresh).toHaveBeenCalledWith("pushed");
      expect(
        (
          await home.backend.attest({
            accountId: added.id,
            providerId: MISTRAL_VIBE_PROVIDER_ID,
            dir: join(accountsDir, MISTRAL_VIBE_PROVIDER_ID, added.id),
          })
        )?.account?.budget?.usagePercentage,
      ).toBe(75);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("records a typed signed_out cut-off and forgets pushed windows", async () => {
    const root = scratch("infinitary-vibe-quota-out-");
    const accountsDir = join(root, "accounts");
    const accountFile = writeAccountFixture(root, { usage: 30 });
    try {
      const home = new VibeHome({
        env: () => ({ VIBE_ACP_BIN: fakeBin(root) }),
        args: ["--account-file", accountFile],
      });
      const vault = AccountVault.create({ accountsDir }, { backends: [home.backend] });
      const store = new PushedQuotaStore();
      const cutOffs: unknown[] = [];
      home.connect(
        vault,
        store,
        { refresh: async () => undefined },
        (_id, cutOff) => {
          cutOffs.push(cutOff);
          vault.noteCutOff(_id, cutOff);
        },
        accountsDir,
      );
      const added = await vault.add(MISTRAL_VIBE_PROVIDER_ID, "oauth", bridge());
      await home.readUsage(added.id);
      expect(store.windowsFor(added.id)).toHaveLength(1);
      writeAccountFixture(root, { signedOut: true });
      const signedOut = await home.readUsage(added.id);
      expect(signedOut?.authStatus?.authenticated).toBe(false);
      expect(store.windowsFor(added.id)).toEqual([]);
      expect(cutOffs).toContainEqual({ class: "signed_out" });
      expect(vault.cutOff(added.id)?.class).toBe("signed_out");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("pushes no window for a signed-in account whose account read lacks a budget", async () => {
    const root = scratch("infinitary-vibe-quota-nobudget-");
    const accountsDir = join(root, "accounts");
    const accountFile = writeAccountFixture(root, { budget: false });
    try {
      const home = new VibeHome({
        env: () => ({ VIBE_ACP_BIN: fakeBin(root) }),
        args: ["--account-file", accountFile],
      });
      const vault = AccountVault.create({ accountsDir }, { backends: [home.backend] });
      const store = new PushedQuotaStore();
      const refresh = vi.fn();
      home.connect(vault, store, { refresh }, () => undefined, accountsDir);
      const added = await vault.add(MISTRAL_VIBE_PROVIDER_ID, "oauth", bridge());
      const noteReading = vi.spyOn(vault, "noteReading");
      refresh.mockClear();
      const read = await home.readUsage(added.id);
      expect(read?.account?.budget ?? null).toBeNull();
      expect(store.windowsFor(added.id)).toEqual([]);
      expect(noteReading).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
