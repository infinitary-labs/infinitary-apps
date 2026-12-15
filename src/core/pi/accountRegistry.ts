import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { writePrivate } from "../devices/identity";
import { UnsupportedSavedDataError } from "../storage/savedDataCompatibility";
import { type AccountRecord, withReadableCutOff } from "./accountRecord";
import { readOneActiveMigrated } from "./oneActiveRegistry";

export const LEGACY_ACCOUNT_REGISTRY = "registry.json";
export const POLICY_ACCOUNT_REGISTRY = "policy-registry.json";
const POLICY_REGISTRY_VERSION = 2;
export type AccountRegistry = {
  version: number;
  accounts: AccountRecord[];
  pins: Record<string, string>;
  oneActiveMigrated?: string[];
};

export function hasAccountRegistry(dir: string): boolean {
  return existsSync(join(dir, LEGACY_ACCOUNT_REGISTRY)) || hasPolicyRegistry(dir);
}
export function hasPolicyRegistry(dir: string): boolean {
  return existsSync(join(dir, POLICY_ACCOUNT_REGISTRY));
}
function registryPath(dir: string): string {
  if (!hasPolicyRegistry(dir)) return join(dir, LEGACY_ACCOUNT_REGISTRY);
  // An old run may have created a new registry after re-pairing. Never choose or merge their accounts implicitly.
  if (existsSync(join(dir, LEGACY_ACCOUNT_REGISTRY)))
    throw new UnsupportedSavedDataError("persisted-format");
  return join(dir, POLICY_ACCOUNT_REGISTRY);
}

/** The vault's sole metadata record moves; credentials, account ids and provider ids do not. */
export function protectAccountRegistry(dir: string): void {
  const current = registryPath(dir);
  if (hasPolicyRegistry(dir)) return;
  renameSync(current, join(dir, POLICY_ACCOUNT_REGISTRY));
}

export function readAccountRegistry(dir: string): { registry: AccountRegistry; unread: boolean } {
  const path = registryPath(dir);
  const protectedState = hasPolicyRegistry(dir);
  const version = protectedState ? POLICY_REGISTRY_VERSION : 1;
  const empty = (): AccountRegistry => ({ version, accounts: [], pins: {} });
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<AccountRegistry>;
    if (
      raw &&
      typeof raw === "object" &&
      raw.version !== undefined &&
      raw.version !== 1 &&
      !(protectedState && raw.version === POLICY_REGISTRY_VERSION)
    )
      throw new UnsupportedSavedDataError("persisted-format");
    if (raw && typeof raw === "object" && Array.isArray(raw.accounts)) {
      for (const account of raw.accounts) {
        if (
          account &&
          typeof account === "object" &&
          account.daybreakBlue !== undefined &&
          (typeof account.daybreakBlue !== "boolean" || (!protectedState && account.daybreakBlue))
        )
          throw new UnsupportedSavedDataError("persisted-format");
      }
      return {
        registry: {
          version,
          accounts: raw.accounts.map(withReadableCutOff),
          pins: raw.pins && typeof raw.pins === "object" ? raw.pins : {},
          ...readOneActiveMigrated(raw.oneActiveMigrated),
        },
        unread: false,
      };
    }
  } catch (error) {
    if (error instanceof UnsupportedSavedDataError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !protectedState)
      return { registry: empty(), unread: false };
    if (protectedState) throw new UnsupportedSavedDataError("persisted-format");
    return { registry: empty(), unread: true };
  }
  if (protectedState) throw new UnsupportedSavedDataError("persisted-format");
  return { registry: empty(), unread: true };
}

export function writeAccountRegistry(dir: string, registry: AccountRegistry): AccountRegistry {
  const path = registryPath(dir);
  const next = { ...registry, version: hasPolicyRegistry(dir) ? POLICY_REGISTRY_VERSION : 1 };
  writePrivate(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** A proposed choice cannot mutate live metadata before its disk write succeeds. */
export function withDaybreakChoice(
  registry: AccountRegistry,
  accountId: string,
  on: boolean,
): AccountRegistry {
  return {
    ...registry,
    accounts: registry.accounts.map((entry) => {
      if (entry.id !== accountId) return entry;
      const copy = { ...entry };
      if (on) copy.daybreakBlue = true;
      else delete copy.daybreakBlue;
      return copy;
    }),
  };
}
