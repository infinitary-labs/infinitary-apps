import { crewInstructionsText } from "../acp/acpPrompt";
import type { ServedInstructions } from "../orchestrator/seat";
import { hostPlatform } from "../platform";
import type { SessionSpec } from "../session/session";

/** What the instructions read from the session they head. */
export type InstructionsContext = {
  spec: SessionSpec;
  instructions: ServedInstructions | undefined;
  fieldGuide: string;
  platform: NodeJS.Platform | undefined;
  home: string | undefined;
  runbookSkills: readonly { name: string; dir: string }[];
};

/**
 * What an Antigravity crewmate on Windows is told about its shell
 * (docs/antigravity-client.md, "Instructions"): the program runs commands in
 * PowerShell there (PowerShell 7 when installed, else Windows PowerShell 5.1),
 * not bash, and the task commands' Windows launchers run in PowerShell by name.
 */
// i18n-exempt: served to the crewmate's model, never shown
export const ANTIGRAVITY_WINDOWS_SHELL =
  "On Windows, your shell commands run in PowerShell (PowerShell 7 when installed, otherwise Windows PowerShell 5.1), not bash. Infinitary's task commands (such as infinitary-load-axi, infinitary-stops-axi, infinitary-secrets-axi, infinitary-files-axi and infinitary-integrations-axi) run there by name. When calling a task command from PowerShell, pass compact JSON (no spaces outside JSON strings, using \\u0022 for a quote inside a JSON string), use single quotes inside plain words, wrap a spaceless word holding & | < > in double quotes inside single quotes (as '\"R&D\"'), and pass untrusted text through a file where the command takes one (such as infinitary-feedback-axi draft --body-file). If your task has a browser, quote its refs such as '@g1:e5' or write them without @ (g1:e5), because PowerShell reads a bare @ref as splatting.";

/**
 * The app's instructions as the head of a prompt: the role's base, the
 * served text, the working copy's own instruction file, read now, the
 * person's own instructions under the personal opt-in, and the skills -
 * the working copy's, the person's under the opt-in, then the runbook
 * skills none of them names (FI3-789, as Pi and Claude serve them).
 */
export function antigravityInstructionsText(c: InstructionsContext): string | undefined {
  const windows = (c.platform ?? hostPlatform()) === "win32";
  return crewInstructionsText({
    spec: c.spec,
    served: c.instructions,
    notes: [c.fieldGuide, ...(windows ? [ANTIGRAVITY_WINDOWS_SHELL] : [])],
    home: c.home,
    runbookSkills: c.runbookSkills,
  });
}
