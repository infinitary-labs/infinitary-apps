import type { AccountView } from "@shared/accounts";
import { isOneActiveProvider } from "@shared/providers";
import type { QuotaProviderView } from "@shared/quota";
import { rowView } from "./accountRows";

export type FirstmateAccountChoice = { id: string; label: string; unavailable?: string };

/**
 * The accounts of the provider Firstmate answers with, in the list's order,
 * for the Firstmate account picker. One that cannot run Firstmate stays
 * listed with its row's own word for why - paused, sign in again, not
 * ready - and cannot be picked; anything else the app knows it refuses in
 * words. A choice needs two accounts that can answer (the captain, FI3-215),
 * so with fewer the picker offers nothing.
 */
export function firstmateAccountChoices(
  accounts: readonly AccountView[],
  providerId: string | undefined,
  quotaRowFor: (account: AccountView) => QuotaProviderView | undefined,
  now: number,
): FirstmateAccountChoice[] {
  if (!providerId) return [];
  const oneActive = isOneActiveProvider(providerId);
  const choices = accounts
    .filter((account) => account.providerId === providerId && (!oneActive || account.pinned))
    .map((account): FirstmateAccountChoice => {
      const view = rowView(account, quotaRowFor(account), now);
      const blocked =
        view.kind === "paused" ||
        view.kind === "auth" ||
        view.kind === "disconnected" ||
        account.detail !== undefined;
      return {
        id: account.id,
        label: account.label,
        ...(blocked ? { unavailable: view.dotLabel } : {}),
      };
    });
  return choices.filter((choice) => choice.unavailable === undefined).length < 2 ? [] : choices;
}
