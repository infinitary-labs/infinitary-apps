import * as m from "@shared/i18n/messages.generated";
import type { PersonTerminal } from "@shared/personTerminals";

/** A terminal as an update that ends it names it: where its shell started, and on which computer. */
export function personTerminalWords({
  name: computer,
  project,
  folder,
  home,
  task,
}: Pick<PersonTerminal, "name" | "project" | "folder" | "home" | "task">): string {
  return home
    ? m.terminalHomeOn({ computer })
    : m.terminalFolderOn({ folder: task?.key ?? project ?? folder, computer });
}
