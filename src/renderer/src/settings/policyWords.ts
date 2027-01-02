import * as m from "@shared/i18n/messages.generated";
import {
  type ManagedPolicy,
  type ManagedPolicyKey,
  type PolicySourceKind,
  setBy,
} from "@shared/managedPolicy";

/** A source as a person finds it: its kind in words, or a file by its path. */
export function policySourceWords(source: {
  kind: PolicySourceKind | string;
  location: string;
}): string {
  switch (source.kind) {
    case "mac-profile":
      return m.settingsPolicySourceProfile();
    case "mac-profile-user":
      return m.settingsPolicySourceProfileUser();
    case "windows-machine":
      return m.settingsPolicySourceWindowsMachine();
    case "windows-user":
      return m.settingsPolicySourceWindowsUser();
    default:
      return source.location;
  }
}

/** The line under a locked setting, naming the sources that set it. */
export function policyLockedWords(
  sources: readonly { kind: PolicySourceKind | string; location: string }[],
): string {
  return m.settingsPolicyLockedFrom({ sources: sources.map(policySourceWords).join(", ") });
}

/** The sources of a policy key the administrator sets; null where the policy leaves the setting alone. */
export function policySetters(
  policy: ManagedPolicy | null,
  policyKey: ManagedPolicyKey,
): ReturnType<typeof setBy> | null {
  const value = policy?.effective[policyKey];
  if (
    !policy ||
    !value ||
    (typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length)
  )
    return null;
  return setBy(policy, policyKey);
}
