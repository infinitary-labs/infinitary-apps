/** The words a crewmate reads name its computer driver by the command it runs
 * (docs/computer-use.md): `infinitary-computer-axi` in its shell.
 * Every answer, refusal and wake that names this command takes it from here. */

/** The task computer's command on a crewmate's search path (docs/axi-commands.md). */
export const COMPUTER_COMMAND = "infinitary-computer-axi";

export function computerCommand(args?: string): string {
  return `\`${args ? `${COMPUTER_COMMAND} ${args}` : COMPUTER_COMMAND}\``;
}
