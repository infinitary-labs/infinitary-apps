/**
 * Whether this computer's terminals outlive this program as it goes
 * (docs/terminals.md, "The holder"). A window the person quits ends them; a
 * start again, as for an update, and a run with no window leave them to
 * their holder for the next start.
 */
let kept = false;

export function keepTerminals(keep: boolean): void {
  kept = keep;
}

export const terminalsKept = (): boolean => kept;
