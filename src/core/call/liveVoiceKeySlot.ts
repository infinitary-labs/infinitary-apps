import * as m from "@shared/i18n/messages.generated";
import type { SecretConsumer } from "@shared/secrets";
import type { IntegrationKeys } from "../integrations/secrets";
import type { KeyPlace } from "../secrets/keyPlaces";

/** Every key kept for Live voice belongs to one consumer; its settings rows say whose each is. */
export const LIVE_VOICE_CONSUMER = "live-voice" satisfies SecretConsumer;

/** What one keyed request came to; the key never appears in it. */
export type KeyedOutcome<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      why: "no-key" | "rejected" | "region" | "limited" | "unreachable" | "failed" | "unavailable";
    };

/** One provider's key for Live voice: the settings row that names its Secrets entry, and how it is tried. */
export type VoiceKeySlot = {
  /** Whose key it is, as a give names it. */
  provider: "gemini" | "openai";
  label(): string;
  /** The address the key is sent to alone. */
  url: string;
  kept(): string | undefined;
  save(ref: string | undefined): void;
  /** Whether its setting is marked as one whose key was forgotten (`SettingsStore.isKeyForgotten`). */
  forgotten(): boolean;
  /** Its secret was forgotten: it holds no key, and says so until it gets another. */
  forget(): void;
  /** Whether the provider takes this key now. */
  takes(key: string): Promise<boolean>;
  /** A kept secret given here, or its Replace, changed the key. */
  given?: (() => void) | undefined;
  /** The key is gone: what is open on it ends. */
  gone?: () => void;
};

type Hidden = Pick<IntegrationKeys, "forgetHidden">;

/** Keeps a typed key and forgets the one it replaces; throws, with nothing changed, when Secrets cannot. */
export async function keepVoiceKey(
  secrets: Hidden & Pick<IntegrationKeys, "keepTyped">,
  slot: VoiceKeySlot,
  typed: string,
): Promise<void> {
  const value = typed.trim();
  // i18n-exempt: the form sends no empty key, so only a hand-made call meets this
  if (!value) throw new Error("a live voice key cannot be empty");
  const replaced = slot.kept();
  const kept = await secrets.keepTyped({
    label: slot.label(),
    name: slot.label(),
    value: Buffer.from(value, "utf8"),
    consumer: LIVE_VOICE_CONSUMER,
    replaces: replaced,
  });
  if (!kept) throw new Error(m.settingsLiveVoiceKeyNotKept());
  try {
    slot.save(kept.ref);
  } catch (caught) {
    await kept.undo();
    throw caught;
  }
  if (replaced && replaced !== kept.ref) await secrets.forgetHidden(replaced).catch(() => false);
}

export async function removeVoiceKey(secrets: Hidden, slot: VoiceKeySlot): Promise<void> {
  const ref = slot.kept();
  if (!ref) return;
  slot.save(undefined);
  slot.gone?.();
  await secrets.forgetHidden(ref).catch(() => false);
}

/**
 * A kept secret given as one of Live voice's keys (docs/secrets.md, "The
 * other places a key goes"), tried with its provider first. A give that names
 * none means the Gemini key, the only one this place took at first.
 */
export function voiceKeyPlace(secrets: Hidden, slots: readonly VoiceKeySlot[]): KeyPlace {
  const holding = (refs: readonly string[]) =>
    slots.filter((slot) => refs.includes(slot.kept() ?? ""));
  return {
    id: "live-voice",
    // i18n-exempt: served to the asking agent, which reads English
    takes: `name, whose key calls are voiced with: ${slots
      .map((slot) => slot.provider)
      .join(" or ")}, gemini when left out`,
    reads: ["name"],
    find({ name = "gemini" }) {
      const slot = slots.find((one) => one.provider === name.trim().toLowerCase());
      // i18n-exempt: served to the asking agent, which reads English
      if (!slot) return { refused: "it has no such provider" };
      return {
        name: m.settingsLiveVoiceHeading(),
        field: slot.label(),
        sentTo: [new URL(slot.url).origin],
        adds: false,
        replaces: Boolean(slot.kept()),
        at: () => ({ url: slot.url, key: slot.kept() ?? null }),
        async give({ value, keep }) {
          // i18n-exempt: never shown; a give that throws says only that the service did not take the key
          if (!(await slot.takes(value.toString("utf8"))))
            throw new Error("The key was not taken.");
          const ref = await keep(slot.label(), LIVE_VOICE_CONSUMER);
          const replaced = slot.kept();
          slot.save(ref);
          if (replaced) await secrets.forgetHidden(replaced).catch(() => false);
          slot.given?.();
        },
      };
    },
    keys: () =>
      slots.flatMap((slot) => {
        const ref = slot.kept();
        const name = m.settingsLiveVoiceHeading();
        return ref ? [{ ref, id: slot.provider, name, secret: slot.label() }] : [];
      }),
    unkeyed: () => slots.filter((slot) => slot.forgotten()).map((slot) => slot.provider),
    replaced(refs) {
      for (const slot of holding(refs)) slot.given?.();
    },
    forgotten(refs) {
      for (const slot of holding(refs)) {
        slot.forget();
        slot.gone?.();
        slot.given?.();
      }
    },
  };
}
