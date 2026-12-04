import { join } from "node:path";
import { cutOffReason } from "@shared/authFailure";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import type { IntegrationKeys } from "../integrations";
import { probeClaudeToken } from "./claudeAccountProbe";
import { CLAUDE_ACCOUNTS_FILE, type ClaudeAccounts, claudeAccounts } from "./claudeAccounts";
import { adoptDefaultTokenFolder } from "./claudeTokenFolder";
import { runSettingsRows } from "./claudeTokenPool";

/** The part of the account vault the Claude accounts read: the Claude account's record. */
type ClaudeVault = {
  list(): ReadonlyArray<{ id: string; providerId: string }>;
  cutOff(id: string): { class: string; evidence?: unknown; since?: number } | undefined;
  tryAgain(id: string): unknown;
};

/**
 * The Claude accounts a person keeps in Settings, wired to the vault's Claude
 * record and the real probe (docs/claude-accounts.md).
 */
export function claudeAccountsFor(options: {
  vault: ClaudeVault;
  /** The folder the app keeps its own files in. */
  dir: string;
  keys?: IntegrationKeys;
}): ClaudeAccounts {
  const { vault } = options;
  // The tokens the person already keeps in a folder on this Mac, so a launch
  // that no shell answered still runs on them (docs/claude-client.md).
  adoptDefaultTokenFolder();
  const claudeVaultId = (): string | undefined =>
    vault.list().find((account) => account.providerId === CLAUDE_PROVIDER_ID)?.id;
  return claudeAccounts({
    file: join(options.dir, CLAUDE_ACCOUNTS_FILE),
    keys: options.keys,
    probe: (token) => probeClaudeToken(token),
    runSettings: () => runSettingsRows(),
    signIn: () => (claudeVaultId() ? {} : undefined),
    standing: () => {
      const id = claudeVaultId();
      const standing = id ? vault.cutOff(id) : undefined;
      if (standing?.class !== "refused") return { refused: false };
      const said = cutOffReason(standing.evidence as Parameters<typeof cutOffReason>[0]);
      return { refused: true, ...(said ? { said } : {}), since: standing.since ?? 0 };
    },
    tryAgain: () => {
      const id = claudeVaultId();
      if (id) vault.tryAgain(id);
    },
  });
}
