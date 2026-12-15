import type { AccountView } from "@shared/accounts";
import { supportsDaybreak } from "@shared/daybreak";
import * as m from "@shared/i18n/messages.generated";
import type { RowMenuItem } from "../design";

export function daybreakItem(
  account: AccountView,
  onSelect: () => void,
  computer: string,
  off?: string,
  route?: { api: string; url: string },
): Exclude<RowMenuItem, { separator: true }> | null {
  const policy = account.daybreak;
  const legacyRoute =
    !policy &&
    route &&
    supportsDaybreak({ provider: account.providerId, api: route.api }, route.url);
  if (
    account.providerId !== "openai-codex" &&
    !policy?.available &&
    !policy?.enabled &&
    !legacyRoute
  )
    return null;
  // A retained opt-in must remain removable even if the connection's route no longer supports it.
  const unavailable =
    off ??
    (!policy
      ? m.daybreakNeedsUpdate({ computer })
      : !policy.available && !policy.enabled
        ? m.daybreakFailureUnsupported()
        : undefined);
  return {
    id: "daybreak-blue",
    label: m.daybreakLabel(),
    checked: policy?.enabled === true,
    detail: unavailable ?? `${m.daybreakHelp()} ${m.daybreakOff()}`,
    ...(unavailable ? { disabled: true } : {}),
    onSelect,
  };
}
