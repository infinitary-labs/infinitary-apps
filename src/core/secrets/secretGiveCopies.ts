import type { SecretMetadataInput, SecretVault, VaultEntry } from "./vault";

/**
 * The copies connections hold of a kept secret (docs/secrets.md, "One key for
 * a connection and your crewmates"): each is a hidden entry naming its source.
 * The writes here run inside the protected owner's one writer turn.
 */
export function copiesOf(
  entries: readonly VaultEntry[],
  ref: string,
): (VaultEntry & { source: NonNullable<VaultEntry["source"]> })[] {
  return entries.flatMap((entry) =>
    entry.source?.ref === ref ? [{ ...entry, source: entry.source }] : [],
  );
}

/** The kept secret a hidden copy follows, while that secret is still kept. */
export function sourceOf(
  entries: readonly VaultEntry[],
  copy: VaultEntry | undefined,
): VaultEntry | undefined {
  if (!copy?.source || copy.discoverable) return undefined;
  const { ref } = copy.source;
  return entries.find((entry) => entry.ref === ref && entry.discoverable);
}

/** Write a replaced secret's value into every copy; one that fails keeps naming the version it holds. */
async function replaceCopies(vault: SecretVault, saved: VaultEntry, value: Buffer): Promise<void> {
  for (const copy of copiesOf(await vault.list(), saved.ref)) {
    try {
      await vault.put(copy.ref, copy.label, value, {
        source: { ref: saved.ref, version: saved.version },
      });
    } catch {
      // The secret itself is saved. No use opens a copy behind its secret (`behindSource`).
    }
  }
}

/** Copies of a forgotten secret stop naming it; false when one could not be, so its reference must not be used again. */
async function detachCopies(vault: SecretVault, ref: string): Promise<boolean> {
  for (const copy of copiesOf(await vault.list(), ref)) {
    const opened = await vault.open(copy.ref);
    if (!opened) return false;
    try {
      await vault.put(copy.ref, copy.label, opened.value);
    } finally {
      opened.value.fill(0);
    }
  }
  return true;
}

/** Whether a copy's source still stands at the version its give opened, never one replaced since; true for no copy. */
export async function sourceCurrent(
  vault: SecretVault,
  source: VaultEntry["source"],
): Promise<boolean> {
  return !source || (await vault.entry(source.ref))?.version === source.version;
}

/** Whether a copy holds an earlier value than its secret, left by a write that stopped part way. */
export async function behindSource(vault: SecretVault, copy: VaultEntry): Promise<boolean> {
  if (!copy.source || copy.discoverable) return false;
  const source = await vault.entry(copy.source.ref);
  return source?.discoverable === true && source.version !== copy.source.version;
}

/**
 * Save a secret and write it into its connection copies. The caller marks the
 * secret and each copy as being written, so no use reads one before all settle.
 */
export async function putWithCopies(
  vault: SecretVault,
  put: {
    ref: string;
    label: string;
    value: Buffer;
    options: SecretMetadataInput;
    previous: VaultEntry | undefined;
  },
): Promise<VaultEntry | undefined> {
  const { ref, label, value, options, previous } = put;
  // A secret kept anew under a forgotten one's reference is another secret.
  if (!previous && !(await detachCopies(vault, ref))) return undefined;
  const saved = await vault.put(ref, label, value, options);
  if (previous) await replaceCopies(vault, saved, value);
  return saved;
}
