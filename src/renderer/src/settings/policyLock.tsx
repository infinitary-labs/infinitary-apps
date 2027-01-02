import type { ManagedPolicy, ManagedPolicyKey, PolicySourceKind } from "@shared/managedPolicy";
import type React from "react";
import { policyLockedWords, policySetters, policySourceWords } from "./policyWords";
import { SETTINGS_QUIET_TEXT } from "./settingRows";

export { useManagedPolicy } from "./useManagedPolicy";
export { policySourceWords };

/**
 * A setting the administrator's policy locks (docs/managed-policy.md, "In
 * Settings"): its row shows the value in place of its control, with the
 * sources that set it under it, as a value a repository's own settings file
 * sets reads (ProjectFileSettings.tsx). Every row a policy key locks uses
 * these pieces, so the organization's rows read alike wherever they are.
 */

/** A locked setting's value, in place of its control; text only, so the keyboard passes it by. */
export function PolicyLockedValue({ children }: { children: React.ReactNode }) {
  return (
    <span
      data-policy-locked-value=""
      style={{ fontSize: "var(--text-sm)", color: "var(--fg-1)", whiteSpace: "nowrap" }}
    >
      {children}
    </span>
  );
}

/** The line under a locked setting: set by the organization, and from which sources. */
export function PolicyLockedLine({
  policy,
  policyKey,
}: {
  policy: ManagedPolicy | null;
  policyKey: ManagedPolicyKey;
}) {
  const sources = policySetters(policy, policyKey);
  return sources && <PolicySourcesLine policyKey={policyKey} sources={sources} />;
}

/**
 * The same line for sources read where the setting is applied, as an
 * update status carries them for the computer that updates.
 */
export function PolicySourcesLine({
  policyKey,
  sources,
}: {
  policyKey: ManagedPolicyKey;
  sources: readonly { kind: PolicySourceKind | string; location: string }[];
}) {
  return (
    <span
      data-policy-locked={policyKey}
      style={{
        display: "block",
        marginTop: 4,
        fontSize: "var(--text-sm)",
        color: SETTINGS_QUIET_TEXT,
        overflowWrap: "anywhere",
      }}
    >
      {policyLockedWords(sources)}
    </span>
  );
}
