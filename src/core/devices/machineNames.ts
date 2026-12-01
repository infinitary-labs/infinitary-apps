/**
 * A name a person chose to show for a computer (docs/devices.md, "A name for
 * a computer"). Inert until the red tests ask for it.
 */

export type MachineNamesReading =
  | { ok: true; names: ReadonlyMap<string, string> }
  | { ok: false; reason: string };

export function parseMachineNames(_value: unknown): MachineNamesReading {
  return { ok: false, reason: "not built" };
}

export function configureMachineNames(_names: ReadonlyMap<string, string> | undefined): void {}

export function shownMachineName(name: string): string {
  return name;
}
