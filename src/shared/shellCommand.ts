/** The longest shell command a tool start carries, in characters. */
export const OPEN_COMMAND_CHARS = 200;

/**
 * The command a shell call's input names, on one line and cut to
 * `OPEN_COMMAND_CHARS`; nothing for a call whose input has no `command`.
 * Only this field is read, so no other argument of a call leaves its session.
 */
export function shellCommandOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const command = (input as { command?: unknown }).command;
  if (typeof command !== "string") return undefined;
  const line = command.replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length > OPEN_COMMAND_CHARS ? `${line.slice(0, OPEN_COMMAND_CHARS - 1)}…` : line;
}
