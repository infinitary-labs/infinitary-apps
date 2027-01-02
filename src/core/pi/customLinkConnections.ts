import type { CustomApiView } from "@shared/customApi";

/** A saved custom connection view paired with the provider id of its account. */
export type CustomLinkConnection = {
  providerId: string;
  accountId: string;
  view: CustomApiView;
};

/** Saved custom connection views paired with the provider ids of the accounts that own them. */
export function linkConnectionsFor(
  views: readonly CustomApiView[],
  accounts: readonly { id: string; providerId: string }[],
): CustomLinkConnection[] {
  return accounts.flatMap((account) => {
    const view = views.find((entry) => entry.accountId === account.id);
    return view ? [{ providerId: account.providerId, accountId: account.id, view }] : [];
  });
}
