import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { RemoteKind } from "@shared/remoteAccess";

/** What the organization's list leaves open, in words. */
export function remoteAllowsWords(allows: readonly RemoteKind[]): string {
  return allows.length === 0
    ? m.settingsPolicyRemoteOff()
    : m.settingsPolicyListAllowedOnly({ items: formatList(allows.map(connectionKindWords)) });
}

/** One kind's name. */
export function connectionKindWords(kind: RemoteKind): string {
  switch (kind) {
    case "phones":
      return m.settingsPolicyRemoteKindPhones();
    case "computer-windows":
      return m.settingsPolicyRemoteKindWindows();
    case "work-computers":
      return m.settingsPolicyRemoteKindWork();
    case "this-computer-users":
      return m.settingsPolicyRemoteKindUsers();
  }
}

/** The organization's list above the devices, when it limits them. */
export function RemoteAllowsNotice({ allows }: { allows: readonly RemoteKind[] }) {
  return (
    <div className="fm-devices-say" data-devices-remote-policy="" role="status">
      {`${m.settingsPolicyHeading()} · ${m.settingsPolicyRemote()}: ${remoteAllowsWords(allows)}`}
    </div>
  );
}

/** The kinds each Add button pairs: a computer's window or work, a phone, another account here. */
const ADD_KINDS: Record<"mac" | "phone" | "user", readonly RemoteKind[]> = {
  mac: ["computer-windows", "work-computers"],
  phone: ["phones"],
  user: ["this-computer-users"],
};

/** Whether the organization's list leaves an Add button something to pair. */
export function addOpen(
  allows: readonly RemoteKind[] | undefined,
  add: keyof typeof ADD_KINDS,
): boolean {
  return !allows || ADD_KINDS[add].some((kind) => allows.includes(kind));
}
