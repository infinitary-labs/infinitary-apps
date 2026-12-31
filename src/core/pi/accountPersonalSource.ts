import type { PersonalSourceResult } from "@shared/personalSource";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { checkPersonalSource } from "../session/personalFolder";
import type { AccountVault } from "./accountVault";

/**
 * Chooses where a Claude account reads its personal instructions, skills and
 * plugins (docs/personal-resources.md, "A folder for an account"): a Claude
 * Code folder, checked as the choice is made, or null for Home. A choice that
 * fails leaves the account as it was and says why. The folder is saved as the
 * real path it leads to, so a later link change moves nothing under the account.
 */
export async function chooseAccountSource(
  vault: Pick<AccountVault, "get" | "setPersonalSource">,
  accountId: string,
  folder: string | null,
): Promise<PersonalSourceResult> {
  if (folder === null) {
    vault.setPersonalSource(accountId);
    return { ok: true };
  }
  if (vault.get(accountId)?.providerId !== CLAUDE_PROVIDER_ID)
    return { ok: false, why: "not-claude" };
  const checked = await checkPersonalSource(folder);
  if (!checked.ok) return checked;
  vault.setPersonalSource(accountId, checked.folder);
  return { ok: true };
}
