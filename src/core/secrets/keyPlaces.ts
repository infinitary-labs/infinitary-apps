import type { KeyPlaceId, SecretConsumer } from "@shared/secrets";
import type { IntegrationCaller } from "../integrations/binding";
import type { BrokerInput } from "./brokers";
import { canonical } from "./custody";

/**
 * The key fields a kept secret can be given to besides a program's variable
 * (docs/secrets.md, "The other places a key goes"). A service registers its
 * own place beside its broker, with its own check that the key works there;
 * the ask, the card, the confirmation, the copy and the refusals are the same
 * for every place, so a new key field joins here and nowhere else.
 */
export type KeyPlaceNamed = {
  place: string;
  /** Which one, where a place has several: a connection's name, a service or a model. */
  name?: string;
  /** Which of its keys, where it takes several, such as a header's name. */
  field?: string;
  /** Settings the key needs beside it, none of them secret. */
  with?: Record<string, string>;
};

/** What a give's target is, as its card shows it, and the one way a key gets there. */
export type KeyPlaceTarget = {
  /** What gets the key, by its name in Settings. */
  name: string;
  /** What the key is there, in the person's words, such as a header's name. */
  field: string;
  /** Each address the key is sent to, by origin. */
  sentTo: readonly string[];
  /** The press adds it, not only its key. */
  adds: boolean;
  /** It has a key in this field now. */
  replaces: boolean;
  /** The settings the press saves beside the key. */
  details?: readonly { name: string; value: string }[];
  /**
   * What the target is, read afresh at each call: the same answer means the
   * card still tells the truth, so anything a changed setting could send the
   * key elsewhere by belongs in it.
   */
  at(): BrokerInput;
  /**
   * Try the key with the service, then keep it and save its reference; throws
   * with nothing changed when the service refuses it or cannot be reached.
   */
  give(key: GivenKey): Promise<void>;
};

export type GivenKey = {
  /** Zeroed once `give` settles, so a place that needs it longer reads its copy through its broker. */
  value: Buffer;
  /**
   * Keep the place's own copy, a hidden entry that follows the kept secret;
   * throws when Secrets cannot. A copy the place does not name once its give
   * throws is forgotten.
   */
  keep(label: string, consumer?: SecretConsumer): Promise<string>;
};

/** Why a place takes no key as asked: what passes, in words served to the asking agent. */
export type KeyPlaceRefused = { refused: string };

export type KeyPlace = {
  /** As a secret's row, and the place's own row, name it. */
  id: KeyPlaceId;
  /** What it takes, in English for the asking agent: `name`, `field` and `with`. */
  takes: string;
  /** Which of `name` and `field` it reads; one it does not is refused, never ignored. */
  reads?: readonly ("name" | "field")[];
  /** The names `with` may hold here. */
  settings?: readonly string[];
  find(
    to: Omit<KeyPlaceNamed, "place">,
    caller: IntegrationCaller,
  ): KeyPlaceTarget | KeyPlaceRefused | Promise<KeyPlaceTarget | KeyPlaceRefused>;
  /** Every key the place's saved settings use now; it opens nothing. */
  keys(): PlaceKey[];
  /** The ids, as `keys` names them, marked as ones whose key went with its forgotten secret; `KeyPlaces.unkeyed` passes over one `keys` lists. */
  unkeyed?(): string[];
  /** These copies hold a new value: forget any the place keeps in memory. */
  replaced?(refs: readonly string[]): void;
  /** These copies went with their forgotten secret: what used one asks for another key. */
  forgotten?(refs: readonly string[]): void;
};

/** One key a place uses. */
export type PlaceKey = {
  /** Its hidden entry. */
  ref: string;
  /** Which connection, service or model uses it, as its own settings know it. */
  id: string;
  /** What uses it, by name. */
  name: string;
  /**
   * What its secret is called in Secrets when the person types it here;
   * absent for a sign-in's own key, which stays hidden.
   */
  secret?: string;
};

/** A key with the place that uses it. */
export type PlacedKey = PlaceKey & { place: string };

const SETTING_MAX = 4096;

export function validKeyPlaceNamed(to: unknown): to is KeyPlaceNamed {
  if (!to || typeof to !== "object" || Array.isArray(to)) return false;
  const { place, name, field, with: settings, ...rest } = to as Record<string, unknown>;
  const filled = (value: unknown) =>
    typeof value === "string" && value.trim().length > 0 && value.length <= SETTING_MAX;
  return (
    Object.keys(rest).length === 0 &&
    filled(place) &&
    (name === undefined || filled(name)) &&
    (field === undefined || filled(field)) &&
    (settings === undefined ||
      (!!settings &&
        typeof settings === "object" &&
        !Array.isArray(settings) &&
        Object.values(settings).every(filled)))
  );
}

/** Every registered place, by its id; `SecretGives` owns the one list. */
export class KeyPlaces {
  private readonly places = new Map<string, KeyPlace>();

  register(place: KeyPlace): void {
    if (this.places.has(place.id)) throw new Error("Duplicate key place.");
    this.places.set(place.id, place);
  }

  async find(
    { place, ...to }: KeyPlaceNamed,
    caller: IntegrationCaller,
  ): Promise<KeyPlaceTarget | KeyPlaceRefused> {
    const found = this.places.get(place);
    if (!found)
      return {
        // i18n-exempt: served to the asking agent, which reads English
        refused: `No such place, so nothing was asked. These take a key: ${[...this.places.values()]
          .map((one) => `${one.id} (${one.takes})`)
          .join("; ")}. Ask with a new id.`,
      };
    const other = Object.keys(to.with ?? {}).find((name) => !found.settings?.includes(name));
    // i18n-exempt: served to the asking agent, which reads English
    if (other !== undefined) return refusedAt(found, `it has no setting ${other}`);
    const unread = (["name", "field"] as const).find(
      (one) => to[one] !== undefined && !found.reads?.includes(one),
    );
    // i18n-exempt: served to the asking agent, which reads English
    if (unread !== undefined) return refusedAt(found, `it has no ${unread}`);
    const target = await found.find(to, caller);
    return "refused" in target ? refusedAt(found, target.refused) : target;
  }

  keys(): PlacedKey[] {
    return [...this.places.values()].flatMap((place) =>
      place.keys().map((key) => ({ ...key, place: place.id })),
    );
  }

  /** An older build saves a key without clearing its setting's mark, so one that names a key again is passed over. */
  unkeyed(): Pick<PlacedKey, "place" | "id">[] {
    return [...this.places.values()].flatMap((place) => {
      const keyed = new Set(place.keys().map(({ id }) => id));
      return (place.unkeyed?.() ?? [])
        .filter((id) => !keyed.has(id))
        .map((id) => ({ place: place.id, id }));
    });
  }

  replaced(refs: readonly string[]): void {
    for (const place of this.places.values()) place.replaced?.(refs);
  }

  forgotten(refs: readonly string[]): void {
    for (const place of this.places.values()) place.forgotten?.(refs);
  }
}

function refusedAt(place: KeyPlace, why: string): KeyPlaceRefused {
  return {
    // i18n-exempt: served to the asking agent, which reads English
    refused: `${place.id} takes no key as asked, so nothing was asked: ${why}. It takes ${place.takes}. Ask with a new id.`,
  };
}

/** Whether a target is still the one its card shows. */
export function placeStands(target: KeyPlaceTarget): () => boolean {
  const then = canonical(target.at());
  return () => {
    try {
      return canonical(target.at()) === then;
    } catch {
      return false;
    }
  };
}
