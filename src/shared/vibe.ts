import { HERE } from "./deviceNames.ts";
import * as m from "./i18n/messages.generated.ts";
import { MISTRAL_VIBE_PROVIDER_ID } from "./providers.ts";

/**
 * Mistral Vibe's installed `vibe-acp` program (`docs/mistral-vibe.md`): the
 * install page its missing-program link opens, and the words the chip and
 * row say while the program is not installed.
 */

/** Mistral's install instructions for the Vibe CLI that provides `vibe-acp`. */
export const MISTRAL_VIBE_INSTALL_URL = "https://docs.mistral.ai/vibe/code/cli";

/** The product name as the catalog words it. */
export function vibeName(): string {
  return m.accountsVibeName();
}

/** A provider's display name, with the Vibe product name in the catalog's words. */
export function providerLabel(id: string, name: string): string {
  return id === MISTRAL_VIBE_PROVIDER_ID ? vibeName() : name;
}

/** The short note a chip and a connected account show without `vibe-acp`. */
export function vibeMissingNote(): string {
  return m.accountsVibeNotInstalled();
}

/** The sentence a computer without `vibe-acp` shows on the disabled chip. */
export function vibeMissingText(here: string = HERE.this): string {
  return m.accountsVibeMissing({ here });
}

/** The install link beside the disabled chip. */
export function vibeInstallLink(): { label: string; url: string } {
  return { label: m.accountsVibeInstallLink(), url: MISTRAL_VIBE_INSTALL_URL };
}
