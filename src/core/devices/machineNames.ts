import { deviceNameSchema } from "@shared/devices";

/**
 * A name a person chose to show for a computer (docs/devices.md, "A name for
 * a computer"). It is opt in: a run's settings file names a computer as
 * Infinitary shows it today and the name to show instead
 * (`machineNames`, docs/run.md), and nothing else gives a computer a name -
 * with no setting every name is the one it is without this file.
 *
 * It only ever changes what is shown. Where a computer's own name is saved,
 * sent to it or compared with what it announces, the name stays the one it
 * gave, so removing the setting brings every name back.
 */

export type MachineNamesReading =
  | { ok: true; names: ReadonlyMap<string, string> }
  | { ok: false; reason: string };

// i18n-exempt: reasons a run says on its error output to whoever wrote the settings file, naming its keys.
const REFUSALS = {
  notAnObject: '"machineNames" must be an object of names, such as { "Mac mini": "mini" }',
  noName: '"machineNames" names a computer with no name',
  twice: (name: string) => `"machineNames" names "${name}" twice`,
  notText: (name: string) => `"machineNames" must show "${name}" as text`,
  nothing: (name: string) => `"machineNames" shows "${name}" as nothing`,
  notAName: (name: string) =>
    `"machineNames" shows "${name}" as a name that is too long or holds a character that is not text`,
  same: (shown: string) => `"machineNames" shows two computers as "${shown}"`,
};

/**
 * The names a settings file sets, or why they cannot be used. Each reason is
 * part of one sentence that names the file (`RUN_WORDS.settings`).
 */
export function parseMachineNames(value: unknown): MachineNamesReading {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, reason: REFUSALS.notAnObject };
  }
  const names = new Map<string, string>();
  const shownBy = new Map<string, string>();
  for (const [written, shown] of Object.entries(value)) {
    // A computer's name is trimmed where it joins, so a name with spaces at its ends is never one.
    const name = written.trim();
    if (name === "") return { ok: false, reason: REFUSALS.noName };
    if (names.has(name)) return { ok: false, reason: REFUSALS.twice(name) };
    if (typeof shown !== "string") return { ok: false, reason: REFUSALS.notText(name) };
    const trimmed = shown.trim();
    if (trimmed === "") return { ok: false, reason: REFUSALS.nothing(name) };
    if (!deviceNameSchema.safeParse(trimmed).success) {
      return { ok: false, reason: REFUSALS.notAName(name) };
    }
    // Two computers under one name could not be told apart where they are listed.
    if (shownBy.has(trimmed.toLowerCase())) return { ok: false, reason: REFUSALS.same(trimmed) };
    shownBy.set(trimmed.toLowerCase(), name);
    names.set(name, trimmed);
  }
  return { ok: true, names };
}

let chosen: ReadonlyMap<string, string> | undefined;

/** Sets the names this run shows, or none: nothing, or an empty list, is no setting. */
export function configureMachineNames(names: ReadonlyMap<string, string> | undefined): void {
  chosen = names !== undefined && names.size > 0 ? names : undefined;
}

/**
 * The name to show for a computer called `name`: the one a person set for
 * exactly that name, else `name` itself, untouched.
 */
export function shownMachineName(name: string): string {
  return chosen?.get(name) ?? name;
}
