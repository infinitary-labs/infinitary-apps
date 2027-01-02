import type { SecretConsumer } from "@shared/secrets";
import type { BrokeredUse, SecretBroker } from "../secrets/brokers";
import type { KeyPlace } from "../secrets/keyPlaces";
import type { KeyUnavailable, UseState } from "../secrets/requests";

/**
 * Where an integration keeps a key (docs/integrations.md, "Keys"): in
 * Secrets (docs/secrets.md, "App services"), as a hidden entry the crew's
 * catalog never lists, used only through a broker the binding registers -
 * so a value is applied to one checked request, or given to one checked
 * program as it starts, inside the protected owner and never returns to the
 * binding. A sign-in made in the app is its own consent ("App sign-ins"),
 * and so is a key the person gave with a program the binding starts
 * ("Programs that keep running"), so neither use asks. `SecretsSettings`
 * implements it; a run without Secrets keeps no key.
 */
export interface IntegrationKeys {
  /** Whether this run keeps Secrets at all; it never opens the storage to answer. */
  shown(): boolean;
  /** A fresh reference for a key about to be kept, so a move can record it first. */
  reference(label: string): Promise<string | undefined>;
  /**
   * Keep a key under its reference (a fresh one without), answering it;
   * undefined when Secrets cannot now. `forProgram` marks a key a program
   * the binding starts receives.
   */
  keepHidden(input: {
    ref?: string;
    label: string;
    value: Buffer;
    forProgram?: true;
    /** The app service it belongs to, when not an Integrations sign-in. */
    consumer?: SecretConsumer;
  }): Promise<string | undefined>;
  /**
   * Keep a key the person typed as a secret they see, which the crew can ask
   * for, with the connection's own hidden copy, whose reference it answers:
   * the one in `replaces` where that already follows a secret. `undo` takes
   * back what a save that failed would leave, an earlier value put back. Undefined when Secrets cannot now.
   */
  keepTyped(key: TypedKeyInput): Promise<{ ref: string; undo: () => Promise<void> } | undefined>;
  /**
   * The same for a key already kept hidden, such as a program's, which starts
   * before its line is saved; `replaces` is the key it took the place of.
   */
  shareTyped(key: { ref: string; name: string; replaces?: string }): Promise<void>;
  /** Gives each typed key an earlier version kept hidden its secret, once the connections' files are read. */
  settleTyped(): Promise<void>;
  /** Every key kept for a program, so the binding can forget one nothing names; undefined when Secrets cannot answer now. */
  programKeys(): Promise<string[] | undefined>;
  /** Forget a key the integration kept; answers whether it is gone. */
  forgetHidden(ref: string): Promise<boolean>;
  /** Code registered once at composition; never data from an agent or a renderer. */
  registerBroker(broker: SecretBroker): void;
  /**
   * A key field of the service's own that a kept secret can be given to
   * (docs/secrets.md, "The other places a key goes"); absent where no give
   * reaches this run's Secrets.
   */
  registerPlace?(place: KeyPlace): void;
  /**
   * One use through a registered broker, awaited to its end, with the
   * broker's private result, or why it was unavailable.
   */
  use(input: BrokeredUse): Promise<{ state: UseState; result?: unknown; why?: KeyUnavailable }>;
}

/** A key the person typed for a connection (docs/secrets.md, "One key for a connection and your crewmates"). */
export type TypedKeyInput = {
  /** The connection's own hidden entry's label. */
  label: string;
  /** What the secret is called in Secrets, unless one there holds the same value. */
  name: string;
  /** Zeroed once kept. */
  value: Buffer;
  consumer?: SecretConsumer;
  /** The entry the connection uses now: its secret takes this value, for everything that uses it. */
  replaces?: string | undefined;
};

/** The words a key is replaced with wherever it might leave. */
export const REDACTED = "[a kept key]";
