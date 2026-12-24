import { join } from "node:path";
import type { CutOff } from "@shared/authFailure";
import { MISTRAL_VIBE_PROVIDER_ID } from "@shared/providers";
import type { AccountRef } from "../accounts/accountBackend";
import type { AccountVault } from "../pi/accountVault";
import type { PushedQuotaStore, PushedWindow } from "../quota/pushedQuota";
import type { QuotaService } from "../quota/quotaService";
import { isSignedOut, type VibeAttestation } from "./account";
import { VibeAccountBackend, type VibeAccountBackendOptions } from "./vibeAccountBackend";

const FULL_ALLOWANCE = 100;

export function monthlyBudgetWindows(
  attestation: VibeAttestation,
  now: number = Date.now(),
): PushedWindow[] {
  const account = attestation.account;
  if (!account) return [];
  const budget = account.budget;
  if (!budget || !Number.isFinite(budget.usagePercentage)) return [];
  const utilization = Math.max(0, Math.min(1, budget.usagePercentage / FULL_ALLOWANCE));
  const resets = budget.resetAt ? Date.parse(budget.resetAt) : Number.NaN;
  return [
    {
      windowId: "monthly",
      status: utilization >= 1 ? "rejected" : "allowed",
      utilization,
      ...(Number.isFinite(resets) ? { resetsAt: resets } : {}),
      at: now,
    },
  ];
}

export function budgetLeftPercent(attestation: VibeAttestation): number | undefined {
  const budget = attestation.account?.budget;
  if (!budget || !Number.isFinite(budget.usagePercentage)) return undefined;
  return Math.max(0, Math.min(100, 100 - budget.usagePercentage));
}

/**
 * Mistral Vibe's home-side service: holds the account backend and publishes
 * the plan's monthly budget read from `_account/read` into the same pushed
 * quota rows and cut-offs the rest of the app reads.
 */
export class VibeHome {
  readonly backend: VibeAccountBackend;
  private vault: Pick<AccountVault, "list" | "get" | "noteReading" | "noteAccepted"> | undefined;
  private pushed: Pick<PushedQuotaStore, "replace" | "forget"> | undefined;
  private quota: { refresh: Pick<QuotaService, "refresh">["refresh"] } | undefined;
  private noteCutOff: ((accountId: string, cutOff: CutOff) => void) | undefined;
  private accountsDir: string | undefined;
  private readonly now: () => number;

  constructor(options: VibeAccountBackendOptions = {}) {
    this.now = options.now ?? Date.now;
    this.backend = new VibeAccountBackend(options);
  }

  connect(
    vault: Pick<AccountVault, "list" | "get" | "noteReading" | "noteAccepted">,
    pushed: Pick<PushedQuotaStore, "replace" | "forget">,
    quota: { refresh: Pick<QuotaService, "refresh">["refresh"] },
    noteCutOff: (accountId: string, cutOff: CutOff) => void,
    accountsDir: string,
  ): void {
    this.vault = vault;
    this.pushed = pushed;
    this.quota = quota;
    this.noteCutOff = noteCutOff;
    this.accountsDir = accountsDir;
    this.backend.observe({
      onAttestation: (account, attestation) => this.record(account.accountId, attestation),
      onSignedOut: (accountId) => {
        this.pushed?.forget(accountId);
        this.noteCutOff?.(accountId, { class: "signed_out" });
      },
    });
  }

  private record(accountId: string, attestation: VibeAttestation): void {
    const windows = monthlyBudgetWindows(attestation, this.now());
    this.pushed?.replace(accountId, windows);
    const left = budgetLeftPercent(attestation);
    if (left !== undefined) {
      this.vault?.noteReading(accountId, left);
      this.vault?.noteAccepted(accountId);
    } else if (attestation.supported && !isSignedOut(attestation)) {
      this.vault?.noteAccepted(accountId);
    }
    if (windows.length > 0) this.quota?.refresh("pushed");
  }

  private refOf(accountId: string): AccountRef | undefined {
    const account = this.vault?.get(accountId);
    if (!account || account.providerId !== MISTRAL_VIBE_PROVIDER_ID || !this.accountsDir) {
      return undefined;
    }
    return {
      providerId: account.providerId,
      accountId,
      dir: join(this.accountsDir, account.providerId, accountId),
    };
  }

  /** Read this account's plan and monthly budget through `_account/read`, no prompt sent. */
  async readUsage(accountId: string): Promise<VibeAttestation | undefined> {
    const ref = this.refOf(accountId);
    if (!ref) return undefined;
    const attestation = await this.backend.attest(ref);
    if (isSignedOut(attestation)) {
      this.pushed?.forget(accountId);
      this.noteCutOff?.(accountId, { class: "signed_out" });
      return attestation;
    }
    this.record(accountId, attestation);
    return attestation;
  }

  /** Refresh every enabled Vibe account's pushed reading. */
  async checkUsage(): Promise<void> {
    if (!this.vault) return;
    const enabled = this.vault
      .list()
      .filter((account) => account.enabled && account.providerId === MISTRAL_VIBE_PROVIDER_ID);
    await Promise.all(enabled.map((account) => this.readUsage(account.id).catch(() => undefined)));
  }
}
