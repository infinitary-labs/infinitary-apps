import {
  type ElsewhereCheck,
  ISSUED_FIELDS_MAX,
  ISSUED_SLOT_MS,
  type IssuedCapture,
  type UseAsker,
} from "./requests";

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
 * The most live slots held at once: past it, filling a slot burns the one
 * expiring soonest, so credential buffers cannot accumulate without limit.
 */
export const ISSUED_SLOTS_MAX = 16;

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

/**
 * The slot placeholders in a bound environment: one slot, by variable and
 * field, or `refused` for a malformed placeholder or a second distinct
 * slot. Slot names carry no colon (the request shape refuses one), so the
 * first colon after the prefix separates slot from field unambiguously.
 */
export function slotFieldsIn(
  env: Record<string, string>,
): { slot: string; as: Record<string, string> } | "refused" | undefined {
  const as: Record<string, string> = {};
  let slot: string | undefined;
  for (const [name, ref] of Object.entries(env)) {
    if (!ref.startsWith("slot:")) continue;
    const rest = ref.slice("slot:".length);
    const cut = rest.indexOf(":");
    if (cut <= 0) return "refused";
    const named = rest.slice(0, cut);
    if (slot !== undefined && slot !== named) return "refused";
    slot = named;
    as[name] = rest.slice(cut + 1);
  }
  return slot === undefined ? undefined : { slot, as };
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
  const secretEnv = Object.fromEntries(
    Object.entries(env).filter(([, ref]) => !ref.startsWith("slot:")),
  );
  const fields = slotFieldsIn(env);
  if (fields === "refused" || (fields && Object.keys(fields.as).length > ISSUED_FIELDS_MAX))
    return "refused";
  if (!fields) return { secretEnv };
  const spend = peekSlot(slots, fields.slot, asker, successor, fields.as);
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

/** Fresh copies from a live re-peek, burning the slot; undefined when it may not spend. */
function claimSlotSpend(
  slots: IssuedSlots,
  spend: SlotSpend,
  asker: UseAsker | undefined,
  successor: string,
): Record<string, Buffer> | undefined {
  const fresh = peekSlot(slots, spend.slot, asker, successor, spend.as);
  if (!fresh) return undefined;
  const values = slotValues(fresh);
  if (!values) return undefined;
  slots.spend(spend.slot);
  return values;
}

/**
 * Claim a spend at launch into a run's delivery map: re-peek the live slot
 * for this successor, copy fresh values in, then burn it. False when the
 * slot is gone, expired, refilled for another successor, or short a field.
 */
export function claimInto(
  slots: IssuedSlots,
  spend: SlotSpend,
  asker: UseAsker | undefined,
  successor: string,
  values: Record<string, Buffer>,
): boolean {
  const claimed = claimSlotSpend(slots, spend, asker, successor);
  if (!claimed) return false;
  Object.assign(values, claimed);
  return true;
}

/** Whether a pre-check must refuse on the slot alone: not live for this task with every field. */
export function slotProblem(
  slots: IssuedSlots,
  slot: string,
  task: string | undefined,
  as: Record<string, string>,
): boolean {
  return !slots.peekAny(slot, task, Object.values(as));
}

/** A slot run's decision: no saved decision releases it, but a saved Never still refuses. */
export function slotDecision(effect: "never" | "ask" | "allow"): "never" | "ask" {
  return effect === "never" ? "never" : "ask";
}

/**
 * Open a run's kept values into its delivery map, skipping every env entry
 * that is not a kept reference (a successor's slot placeholders among
 * them). False when a kept value will not open as bound.
 */
export async function openKeptValues(
  values: Record<string, Buffer>,
  env: Record<string, string>,
  keptRefs: ReadonlySet<string>,
  open: (ref: string) => Promise<Buffer | undefined>,
): Promise<boolean> {
  for (const [name, ref] of Object.entries(env)) {
    if (!keptRefs.has(ref)) continue;
    const value = await open(ref);
    if (!value) return false;
    values[name] = value;
  }
  return true;
}

/**
 * A slot successor elsewhere's whole pre-check answer, when its facts name
 * slot fields: refused placeholders, a dead slot, or its fresh-card
 * decision. Undefined when no slot field is named.
 */
export function elsewhereSlotAnswer(
  slots: IssuedSlots,
  env: Record<string, string>,
  task: string | undefined,
  effect: "never" | "ask" | "allow",
): ElsewhereCheck | undefined {
  const fields = slotFieldsIn(env);
  if (!fields) return undefined;
  if (fields === "refused") return { problem: "unavailable" };
  if (!slots.peekAny(fields.slot, task, Object.values(fields.as))) return { problem: "secret" };
  return { decision: slotDecision(effect) };
}

/**
 * Fill a producing run's slot from the fields it printed, on success only.
 * Returns the captured field names, and zeroes the run's copies either way.
 */
/** The bound value from an opened kept secret, or undefined (zeroing a mismatch). */
export function boundValue(
  opened: { entry: { version: number; revision: string }; value: Buffer } | undefined,
  bound: { version: number; revision: string } | undefined,
): Buffer | undefined {
  if (
    !opened ||
    !bound ||
    opened.entry.version !== bound.version ||
    opened.entry.revision !== bound.revision
  ) {
    opened?.value.fill(0);
    return undefined;
  }
  return opened.value;
}

/** Fill from one launched run's outcome: its captured fields, only on its success. */
export function fillLaunched(
  slots: IssuedSlots,
  spec: IssuedCapture | undefined,
  asker: UseAsker | undefined,
  launched: object,
): string[] | undefined {
  const outcome = launched as { captured?: Record<string, Buffer>; exitCode?: number };
  return fillCaptured(slots, spec, asker, outcome.captured, outcome.exitCode === 0);
}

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

  /**
   * Copies of the named fields when the slot is live for this task, whatever
   * successor it is bound to: the pre-check's liveness answer, which carries
   * no intent. Binding to the successor stays inject's to enforce.
   */
  peekAny(slot: string, task: string | undefined, fields: readonly string[]): boolean {
    const held = this.live(slot);
    if (!held || (held.task && held.task !== task)) return false;
    return fields.every((field) => held.values.has(field));
  }

  /** Fill a slot, burning any earlier slot of the same name first. */
  fill(
    slot: string,
    task: string | undefined,
    successor: string,
    values: ReadonlyMap<string, Buffer>,
  ): void {
    this.burn(slot);
    this.sweep();
    while (this.slots.size >= ISSUED_SLOTS_MAX) {
      const soonest = [...this.slots.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
      if (!soonest) break;
      this.burn(soonest[0]);
    }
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

  /** Burn every expired slot, so expiry needs no touch of the same name. */
  private sweep(): void {
    for (const name of [...this.slots.keys()]) this.live(name);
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
