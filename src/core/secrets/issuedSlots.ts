import { ISSUED_FIELDS_MAX, ISSUED_SLOT_MS, type IssuedCapture, type UseAsker } from "./requests";

/**
 * One-use host slots for credentials a provider issued to an approved run
 * (docs/secrets.md, "An issued credential for the next write"). A slot holds
 * named fields captured from a producer run's private output, is bound to the
 * asking task that produced it and to one successor intent, and expires:
 * expiry burns it like spending does. Nothing here is written to disk, and a
 * value leaves only inside its successor run's own delivery, as a kept
 * secret's does through the one-take handoff.
 */
type Slot = {
  /** The task that produced it; absent when no task asked. */
  task?: string;
  /** The one successor intent that may spend it. */
  successor: string;
  /** Field name to value, held only until the single spend or expiry. */
  values: Map<string, Buffer>;
  expiresAt: number;
};

export type SlotSpend = { slot: string; as: Record<string, string>; values: Map<string, Buffer> };

/**
 * The bound names a successor run carries in its facts for slot fields:
 * `slot:<slot>:<field>` by variable, so the operation key binds field names
 * and never a value, here and on a computer that runs work alike.
 */
export function slotPlaceholders(slot: string, as: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(as).map(([name, field]) => [name, `slot:${slot}:${field}`]),
  );
}

/** The environment a run binds: kept references, plus slot placeholders by variable. */
export function boundEnv(input: {
  env: Record<string, string>;
  fromSlot?: { slot: string; as: Record<string, string> };
}): Record<string, string> {
  return {
    ...input.env,
    ...(input.fromSlot ? slotPlaceholders(input.fromSlot.slot, input.fromSlot.as) : {}),
  };
}

/** A live slot for this successor run, or undefined when it may not spend. */
export function peekSlot(
  slots: IssuedSlots,
  slot: string,
  asker: UseAsker | undefined,
  successor: string,
  as: Record<string, string>,
): SlotSpend | undefined {
  const values = slots.peek(slot, asker?.task, successor, Object.values(as));
  return values ? { slot, as, values } : undefined;
}

/**
 * The spend a run here asks for: its slot when the intent bound to it may
 * spend, `refused` when it named a slot it may not, undefined when it named
 * none. The slot must be live before any card.
 */
export function runSlotSpend(
  slots: IssuedSlots,
  input: { id: string; fromSlot?: { slot: string; as: Record<string, string> } },
  asker: UseAsker | undefined,
): SlotSpend | "refused" | undefined {
  if (!input.fromSlot) return undefined;
  return peekSlot(slots, input.fromSlot.slot, asker, input.id, input.fromSlot.as) ?? "refused";
}

/**
 * A run elsewhere's slot fields, read from its bound facts' placeholder
 * names, beside the env entries that are kept references. `refused` when the
 * placeholders are malformed or name more fields than a slot holds.
 */
export function elsewhereSlot(
  env: Record<string, string>,
  slots: IssuedSlots,
  asker: UseAsker | undefined,
  successor: string,
): { spend?: SlotSpend; secretEnv: Record<string, string> } | "refused" {
  const as: Record<string, string> = {};
  const secretEnv: Record<string, string> = {};
  let slot: string | undefined;
  for (const [name, ref] of Object.entries(env)) {
    if (!ref.startsWith("slot:")) {
      secretEnv[name] = ref;
      continue;
    }
    const rest = ref.slice("slot:".length);
    const cut = rest.indexOf(":");
    if (cut <= 0) return "refused";
    slot = rest.slice(0, cut);
    as[name] = rest.slice(cut + 1);
  }
  if (Object.keys(as).length > ISSUED_FIELDS_MAX) return "refused";
  if (!slot || Object.keys(as).length === 0) return { secretEnv };
  const spend = peekSlot(slots, slot, asker, successor, as);
  return spend ? { spend, secretEnv } : "refused";
}

/** Copies of a spend's values by variable, or undefined when a field is gone. */
export function slotValues(spend: SlotSpend): Record<string, Buffer> | undefined {
  const values: Record<string, Buffer> = {};
  for (const [name, field] of Object.entries(spend.as)) {
    const value = spend.values.get(field);
    if (!value) return undefined;
    values[name] = Buffer.from(value);
  }
  return values;
}

/**
 * Put a spend's values into a run's delivery map by variable. False when a
 * field is gone, so the run ends before anything starts.
 */
export function applySlotSpend(values: Record<string, Buffer>, spend: SlotSpend): boolean {
  const spent = slotValues(spend);
  if (!spent) return false;
  Object.assign(values, spent);
  return true;
}

/**
 * Fill a producing run's slot from the fields it printed, on success only.
 * Returns the captured field names, and zeroes the run's copies either way.
 */
export function fillCaptured(
  slots: IssuedSlots,
  spec: IssuedCapture | undefined,
  asker: UseAsker | undefined,
  captured: Record<string, Buffer> | undefined,
  succeeded: boolean,
): string[] | undefined {
  if (!captured) return undefined;
  let names: string[] | undefined;
  if (spec && succeeded) {
    const held = spec.fields.filter((field) => captured[field]);
    if (held.length > 0) {
      slots.fill(
        spec.slot,
        asker?.task,
        spec.successor,
        new Map(held.map((field) => [field, captured[field] as Buffer])),
      );
      names = held;
    }
  }
  for (const value of Object.values(captured)) value.fill(0);
  return names;
}

export class IssuedSlots {
  private readonly slots = new Map<string, Slot>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Fill a slot, burning any earlier slot of the same name first. */
  fill(
    slot: string,
    task: string | undefined,
    successor: string,
    values: ReadonlyMap<string, Buffer>,
  ): void {
    this.burn(slot);
    this.slots.set(slot, {
      ...(task ? { task } : {}),
      successor,
      values: new Map([...values].map(([name, value]) => [name, Buffer.from(value)])),
      expiresAt: this.now() + ISSUED_SLOT_MS,
    });
  }

  /**
   * Copies of the named fields, when this successor intent and task may spend
   * the slot and every field is held. Peeking spends nothing, so a successor
   * refused before its launch may be asked again under the same intent.
   */
  peek(
    slot: string,
    task: string | undefined,
    successor: string,
    fields: readonly string[],
  ): Map<string, Buffer> | undefined {
    const held = this.live(slot);
    if (!held || held.successor !== successor) return undefined;
    if (held.task && held.task !== task) return undefined;
    const out = new Map<string, Buffer>();
    for (const field of fields) {
      const value = held.values.get(field);
      if (!value) {
        for (const copy of out.values()) copy.fill(0);
        return undefined;
      }
      out.set(field, Buffer.from(value));
    }
    return out;
  }

  /** Spend a slot once: its values are zeroed and gone, whatever the successor run then does. */
  spend(slot: string): void {
    this.burn(slot);
  }

  /** Whether a live slot of this name waits for this successor and task. */
  holds(slot: string, task: string | undefined, successor: string): boolean {
    const held = this.live(slot);
    return !!held && held.successor === successor && (!held.task || held.task === task);
  }

  private live(slot: string): Slot | undefined {
    const held = this.slots.get(slot);
    if (!held) return undefined;
    if (this.now() >= held.expiresAt) {
      this.burn(slot);
      return undefined;
    }
    return held;
  }

  private burn(slot: string): void {
    const held = this.slots.get(slot);
    if (!held) return;
    for (const value of held.values.values()) value.fill(0);
    this.slots.delete(slot);
  }
}
