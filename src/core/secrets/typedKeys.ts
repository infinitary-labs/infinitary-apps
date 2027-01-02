import type { SecretUsedBy } from "@shared/secrets";
import type { IntegrationKeys, TypedKeyInput } from "../integrations/secrets";
import type { SecretAppServices } from "./appServices";
import type { PlacedKey } from "./keyPlaces";
import type { ProtectedSecrets } from "./protected";
import { copiesOf, sourceOf } from "./secretGiveCopies";
import type { NamedKey } from "./sharedKeys";
import type { VaultEntry } from "./vault";

type Owner = { protected: ProtectedSecrets };

/**
 * The keys a person types for a connection, for Settings' controller
 * (`SecretsSettings`; docs/secrets.md, "One key for a connection and your
 * crewmates"). `SharedKeys` writes them inside the protected owner; this one
 * names them, moves those an earlier version kept hidden, and says which
 * connections use each secret.
 */
export class TypedKeys
  implements Pick<IntegrationKeys, "keepTyped" | "shareTyped" | "settleTyped">
{
  constructor(
    private readonly host: {
      ready: (initialize?: boolean) => Promise<Owner | undefined>;
      changed: () => void;
      services: Pick<SecretAppServices, "freshReference" | "written">;
      /** Every key a connection or service uses now, by what its saved settings name. */
      keys: () => PlacedKey[];
      /** Each whose typed key went with its forgotten secret and that names no other. */
      unkeyed: () => Pick<PlacedKey, "place" | "id">[];
    },
  ) {}

  async keepTyped(
    key: TypedKeyInput,
  ): Promise<{ ref: string; undo: () => Promise<void> } | undefined> {
    const { services } = this.host;
    const picked: string[] = [];
    try {
      const owner = await this.host.ready(true);
      const made = await owner?.protected.shared.keep(key, async (name) => {
        const ref = await services.freshReference(owner, name);
        picked.push(ref);
        return ref;
      });
      if (!owner || !made) return undefined;
      return {
        ref: made.copy,
        undo: async () => {
          await made.undo().catch(() => undefined);
          this.host.changed();
        },
      };
    } catch {
      return undefined;
    } finally {
      for (const ref of picked) services.written(ref);
      key.value.fill(0);
      this.host.changed();
    }
  }

  async shareTyped(key: { ref: string; name: string; replaces?: string }): Promise<void> {
    const owner = await this.host.ready().catch(() => undefined);
    if (owner)
      await this.step(owner, (fresh) => owner.protected.shared.share(key, this.named(), fresh));
  }

  async settleTyped(): Promise<void> {
    const owner = await this.host.ready().catch(() => undefined);
    if (owner) await this.settle(owner);
  }

  /** What an opening makes whole: each copy level with its secret, and each typed key with one. */
  async settle(owner: Owner): Promise<void> {
    if (owner.protected.availability !== "available") return;
    await this.step(owner, (fresh) => owner.protected.shared.settle(this.named(), fresh));
  }

  /** Every typed key in use, with the name its secret takes. */
  private named(): NamedKey[] {
    return this.host
      .keys()
      .flatMap(({ ref, secret }) => (secret === undefined ? [] : [{ ref, name: secret }]));
  }

  /** A step an opening repeats, so one that fails now leaves each key working as it was. */
  private async step(
    owner: Owner,
    run: (fresh: (name: string) => Promise<string>) => Promise<void>,
  ): Promise<void> {
    const { services } = this.host;
    const picked: string[] = [];
    try {
      await run(async (name) => {
        const ref = await services.freshReference(owner, name);
        picked.push(ref);
        return ref;
      });
    } catch {
      // The next opening takes it up.
    } finally {
      for (const ref of picked) services.written(ref);
      if (picked.length > 0) this.host.changed();
    }
  }

  /** What uses each kept secret through a copy, by the secret's reference. */
  usedBy(entries: readonly VaultEntry[]): (ref: string) => UsedBy[] {
    const keys = this.host.keys();
    return (ref) => {
      const copies = new Set(copiesOf(entries, ref).map((copy) => copy.ref));
      const used = new Map<string, UsedBy>();
      for (const { ref: copy, place, id, name } of keys)
        if (copies.has(copy)) used.set(JSON.stringify([place, id]), { place, id, name });
      return [...used.values()];
    };
  }

  /** The connections whose typed key is no longer kept, which ask for another. */
  missing(entries: readonly VaultEntry[]): Pick<UsedBy, "place" | "id">[] {
    const kept = new Set(entries.map((entry) => entry.ref));
    const missing = new Map<string, Pick<UsedBy, "place" | "id">>();
    for (const { ref, place, id, secret } of this.host.keys())
      if (secret !== undefined && !kept.has(ref))
        missing.set(JSON.stringify([place, id]), { place, id });
    for (const { place, id } of this.host.unkeyed())
      missing.set(JSON.stringify([place, id]), { place, id });
    return [...missing.values()];
  }

  /** The entries with a row of their own: a secret's copies show on its row. */
  rows(entries: readonly VaultEntry[]): VaultEntry[] {
    return entries.filter((entry) => !sourceOf(entries, entry));
  }
}

/** A connection or service a secret is used by, as its row names and opens it. */
export type UsedBy = SecretUsedBy;
