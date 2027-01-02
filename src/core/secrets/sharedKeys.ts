import { timingSafeEqual } from "node:crypto";
import type { SecretConsumer } from "@shared/secrets";
import { behindSource, copiesOf, putWithCopies, sourceOf } from "./secretGiveCopies";
import type { SecretVault, VaultEntry } from "./vault";

/** A key a person typed for a connection, as its service keeps it. */
export type TypedKey = {
  /** The hidden copy's own label. */
  label: string;
  /** What its secret is called in Secrets, unless one there holds the same value already. */
  name: string;
  value: Buffer;
  consumer?: SecretConsumer;
  forProgram?: true;
  /** The copy the connection uses now: its secret takes the new value, and every copy with it. */
  replaces?: string;
};

/** What a keep answers: the connection's copy, and what takes the keep back where the connection could not be saved. */
export type KeptKey = { copy: string; undo: () => Promise<void> };

/** A hidden key a service uses, with the name its secret takes. */
export type NamedKey = { ref: string; name: string };

/** A reference no entry, copy, rule or history names. */
type Reference = (name: string) => Promise<string>;

/**
 * One key for a connection and the crew (docs/secrets.md, "One key for a
 * connection and your crewmates"): a typed key is a secret the person sees,
 * and its connection holds a hidden copy naming it. The protected owner hands
 * in its one writer turn, so each step here is made whole or repeats at the
 * next opening onto the same entries. Values are compared only in here.
 */
export class SharedKeys {
  constructor(
    private readonly vault: SecretVault | undefined,
    private readonly host: {
      change: <T>(work: () => Promise<T>) => Promise<T>;
      current: () => Promise<boolean>;
      /** Ends what was prepared or allowed at these entries' earlier values, and every use read while `work` runs. */
      writing: <T>(refs: readonly string[], work: () => Promise<T>) => Promise<T>;
      /** These copies hold another value now; it returns at once. */
      replaced: (copies: readonly string[]) => void;
      /** These copies are gone with their secret; it returns at once. */
      forgotten: (copies: readonly string[]) => void;
    },
  ) {}

  /** The turn every step takes, with nothing done while the vault cannot be read. */
  private turn<T>(work: (vault: SecretVault) => Promise<T>): Promise<T | undefined> {
    return this.host.change(async () => {
      const { vault } = this;
      return vault && (await this.host.current()) ? work(vault) : undefined;
    });
  }

  /**
   * Keep a typed key as a secret and its connection's copy, answering the
   * copy. Where the connection's earlier key follows a secret, that secret
   * takes the value and the same copy is answered.
   */
  keep(key: TypedKey, reference: Reference): Promise<KeptKey | undefined> {
    return this.turn(async (vault) => {
      const entries = await vault.list();
      const earlier = entries.find((entry) => entry.ref === key.replaces);
      const secret = sourceOf(entries, earlier);
      if (earlier && secret) {
        const before = await vault.held(secret.ref);
        if (!before) return undefined;
        await this.replace(vault, secret, key.value, entries);
        const typed = await vault.held(secret.ref);
        return { copy: earlier.ref, undo: () => this.putBack(secret.ref, before, typed) };
      }
      const same = await holding(vault, entries, key.value);
      // The secret's first, so its reference, which the crew reads, takes the plain name.
      const ref = same?.ref ?? (await reference(key.name));
      const copy = await reference(key.label);
      return this.host.writing(same ? [copy] : [copy, ref], async () => {
        // The copy first: one left alone by a stop here is named by no connection, so nothing uses it.
        await vault.put(copy, key.label, key.value, {
          discoverable: false,
          ...(key.forProgram ? { forProgram: key.forProgram } : {}),
          ...(key.consumer ? { consumer: key.consumer } : {}),
          source: { ref, version: same?.version ?? 1 },
        });
        if (same) return { copy, undo: () => this.takeBack(copy) };
        try {
          const made = await vault.put(ref, key.name, key.value, { discoverable: true });
          return { copy, undo: () => this.takeBack(copy, made) };
        } catch (error) {
          await vault.remove(copy);
          throw error;
        }
      });
    });
  }

  /** Forget the copy a keep made, and the secret made with it unless something else came to use it. */
  private async takeBack(copy: string, made?: VaultEntry): Promise<void> {
    await this.turn(async (vault) => {
      const entries = await vault.list();
      const secret = entries.find(
        (entry) => entry.ref === made?.ref && entry.revision === made.revision,
      );
      const alone = secret && copiesOf(entries, secret.ref).every(({ ref }) => ref === copy);
      return this.remove(vault, [copy, ...(alone ? [secret.ref] : [])]);
    });
  }

  /** Give a secret and its copies the value they had `before`, while it still holds the one `typed`. */
  private async putBack(ref: string, before: HeldRecord, typed?: HeldRecord): Promise<void> {
    await this.turn(async (vault) => {
      const earlier = before();
      const later = typed?.();
      try {
        const entries = await vault.list();
        const now = entries.filter((entry) => entry.ref === ref);
        const secret = later && (await holding(vault, now, later.value));
        if (earlier && secret) await this.replace(vault, secret, earlier.value, entries);
      } finally {
        earlier?.value.fill(0);
        later?.value.fill(0);
      }
    });
  }

  /**
   * Make a hidden key already in use a secret's copy: one typed for a program
   * that had to start with it first. `replaces` is the key it took the place
   * of, whose secret then takes this value, unless another connection uses
   * that secret too: what a person edits on one server changes that server alone.
   * `keys` are every typed key in use, as `settle` takes them.
   */
  async share(
    key: NamedKey & { replaces?: string },
    keys: readonly NamedKey[],
    reference: Reference,
  ): Promise<void> {
    await this.turn(async (vault) => {
      const entries = await vault.list();
      const copy = entries.find((entry) => entry.ref === key.ref);
      if (!copy || copy.discoverable || sourceOf(entries, copy)) return;
      const secret = sourceOf(
        entries,
        entries.find((entry) => entry.ref === key.replaces),
      );
      const others =
        secret && copiesOf(entries, secret.ref).some(({ ref }) => ref !== key.replaces);
      if (!secret || others) return this.link(vault, copy, key.name, entries, keys, reference);
      await opened(vault, copy.ref, async (value) => {
        const saved = await this.replace(vault, secret, value, entries, [key.replaces ?? ""]);
        if (saved) await this.follow(vault, copy, saved, value);
      });
    });
  }

  /**
   * Once Secrets opens: a copy left behind its secret takes its value, then
   * each key a connection uses with no secret of its own gets one. One that
   * cannot be written now stays as it is, for the next opening.
   */
  async settle(keys: readonly NamedKey[], reference: Reference): Promise<void> {
    await this.turn(async (vault) => {
      await this.levelAll(vault, await vault.list());
      for (const { ref, name } of keys) {
        const entries = await vault.list();
        const copy = entries.find((entry) => entry.ref === ref);
        if (!copy || copy.discoverable || sourceOf(entries, copy)) continue;
        await this.link(vault, copy, name, entries, keys, reference).catch(() => undefined);
      }
    });
  }

  /** Brings these copies level with their secrets, where any is behind. */
  async level(refs: readonly string[]): Promise<void> {
    const { vault } = this;
    if (!vault) return;
    for (const ref of refs) {
      const entry = await vault.entry(ref);
      if (!entry || !(await behindSource(vault, entry))) continue;
      await this.turn(async () =>
        this.levelAll(
          vault,
          (await vault.list()).filter((one) => one.discoverable || one.ref === ref),
        ),
      );
    }
  }

  /** Forget a secret, where it still reads as the caller saw it, with every copy connections hold of it. */
  forget(ref: string, version?: number, revision?: string): Promise<boolean | undefined> {
    return this.turn(async (vault) => {
      const entries = await vault.list();
      const current = entries.find((entry) => entry.ref === ref);
      if (version !== undefined && current?.version !== version) return false;
      if (revision !== undefined && current?.revision !== revision) return false;
      const copies = copiesOf(entries, ref).map((copy) => copy.ref);
      try {
        // The copies first: a stop part way leaves the secret on its row, to forget again.
        return await this.remove(vault, [...copies, ref]);
      } finally {
        if (copies.length > 0) this.host.forgotten(copies);
      }
    });
  }

  private remove(vault: SecretVault, refs: readonly string[]): Promise<boolean> {
    return this.host.writing(refs, async () => {
      for (const ref of refs) await vault.remove(ref);
      return true;
    });
  }

  private async replace(
    vault: SecretVault,
    secret: VaultEntry,
    value: Buffer,
    entries: readonly VaultEntry[],
    quiet: readonly string[] = [],
  ): Promise<VaultEntry | undefined> {
    const { ref, label } = secret;
    const copies = copiesOf(entries, ref).map((copy) => copy.ref);
    const saved = await this.host.writing([ref, ...copies], () =>
      putWithCopies(vault, { ref, label, value, options: {}, previous: secret }),
    );
    const told = copies.filter((copy) => !quiet.includes(copy));
    if (told.length > 0) this.host.replaced(told);
    return saved;
  }

  /**
   * The secret first: a stop before its copy names it repeats onto the same
   * secret, by its value. A program's key never joins a secret another
   * program's follows: two servers that merely say the same value each have their own.
   */
  private async link(
    vault: SecretVault,
    copy: VaultEntry,
    name: string,
    entries: readonly VaultEntry[],
    keys: readonly NamedKey[],
    reference: Reference,
  ): Promise<void> {
    await opened(vault, copy.ref, async (value) => {
      const open = copy.forProgram
        ? entries.filter(({ ref }) => !copiesOf(entries, ref).some((each) => each.forProgram))
        : entries;
      let secret = await holding(vault, open, value);
      await this.renameLeft(vault, name, entries, keys, secret?.ref);
      if (!secret) {
        const ref = await reference(name);
        secret = await this.host.writing([ref], () =>
          vault.put(ref, name, value, { discoverable: true }),
        );
      }
      await this.follow(vault, copy, secret, value);
    });
  }

  /**
   * A secret still called `name` that only other connections use now takes the
   * name one of them gives it, so no two read the same. One the person named
   * otherwise keeps its name, and no connection starts again: its value stays.
   */
  private async renameLeft(
    vault: SecretVault,
    name: string,
    entries: readonly VaultEntry[],
    keys: readonly NamedKey[],
    joined: string | undefined,
  ): Promise<void> {
    for (const left of entries) {
      if (!left.discoverable || left.label !== name || left.ref === joined) continue;
      const copies = copiesOf(entries, left.ref).map(({ ref }) => ref);
      const users = keys.filter(({ ref }) => copies.includes(ref));
      const [user] = users;
      if (!user || users.some((one) => one.name === name)) continue;
      await opened(vault, left.ref, (value) =>
        this.replace(vault, { ...left, label: user.name }, value, entries, copies),
      );
    }
  }

  private async follow(
    vault: SecretVault,
    copy: VaultEntry,
    secret: VaultEntry,
    value: Buffer,
  ): Promise<void> {
    await this.host.writing([copy.ref], () =>
      vault.put(copy.ref, copy.label, value, {
        source: { ref: secret.ref, version: secret.version },
      }),
    );
  }

  private async levelAll(vault: SecretVault, entries: readonly VaultEntry[]): Promise<void> {
    const levelled: string[] = [];
    for (const copy of entries) {
      const secret = sourceOf(entries, copy);
      if (!secret || secret.version === copy.source?.version) continue;
      await opened(vault, secret.ref, (value) => this.follow(vault, copy, secret, value)).then(
        () => levelled.push(copy.ref),
        () => undefined,
      );
    }
    if (levelled.length > 0) this.host.replaced(levelled);
  }
}

type HeldRecord = NonNullable<Awaited<ReturnType<SecretVault["held"]>>>;

/** The visible secret holding exactly this value, which a second one is never made beside. */
async function holding(
  vault: SecretVault,
  entries: readonly VaultEntry[],
  value: Buffer,
): Promise<VaultEntry | undefined> {
  for (const entry of entries) {
    if (!entry.discoverable) continue;
    const kept = await vault.open(entry.ref);
    if (!kept) continue;
    const same = kept.value.length === value.length && timingSafeEqual(kept.value, value);
    kept.value.fill(0);
    if (same) return kept.entry;
  }
  return undefined;
}

/** Runs `work` with an entry's value, zeroed after. */
async function opened(
  vault: SecretVault,
  ref: string,
  work: (value: Buffer) => Promise<unknown>,
): Promise<void> {
  const kept = await vault.open(ref);
  // i18n-exempt: never shown; the entry stays as it is for the next opening
  if (!kept) throw new Error("The entry could not be read.");
  try {
    await work(kept.value);
  } finally {
    kept.value.fill(0);
  }
}
