import { HERE } from "./deviceNames.ts";
import * as m from "./i18n/messages.generated.ts";

/**
 * Mistral Vibe's installed `vibe-acp` program (`docs/mistral-vibe.md`): the
 * install page its missing-program link opens, and the words the chip and
 * row say while the program is not installed.
 */

/** Mistral's install instructions for the Vibe CLI that provides `vibe-acp`. */
export const MISTRAL_VIBE_INSTALL_URL = "https://docs.mistral.ai/vibe/code/cli";

/** The sentence a computer without `vibe-acp` shows on the disabled chip. */
export function vibeMissingText(here: string = HERE.this): string {
  return m.accountsVibeMissing({ here });
}

/** The install link beside the disabled chip. */
export function vibeInstallLink(): { label: string; url: string } {
  return { label: m.accountsVibeInstallLink(), url: MISTRAL_VIBE_INSTALL_URL };
}
