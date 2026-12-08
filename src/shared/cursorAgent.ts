import { HERE } from "./deviceNames.ts";
import * as m from "./i18n/messages.generated.ts";
import type { SignInWarning } from "./providers.ts";

/**
 * A Cursor plan run through the agent program the person installed, Grok
 * Build (`grok`, also installed as `cursor-agent`), in its mode for other
 * apps (outside request #379; docs/cursor-agent-client.md): the provider id
 * its accounts are stored under, which is also the provider a model it
 * serves is named under, and the words its sign-in shows before anything
 * starts. Shared so the renderer, the core and the tests never drift on them.
 *
 * The id is new: `cursor` names the Cursor backend that was removed, whose
 * stored accounts and tasks stay skipped (`RETIRED_PROVIDER_IDS`).
 */

/** The provider id of a Cursor plan run through the installed Grok Build program. */
export const CURSOR_AGENT_PROVIDER_ID = "cursor-agent";

/** Cursor's acceptable use policy, which the sign-in quotes and links to. */
export const CURSOR_ACCEPTABLE_USE_URL = "https://cursor.com/acceptable-use-policy";

/** Cursor's terms of service, which the sign-in links to beside the policy. */
export const CURSOR_TERMS_URL = "https://cursor.com/terms-of-service";

/**
 * The passage of Cursor's acceptable use policy (updated August 11, 2026)
 * that bears on another app running its program, quoted as Cursor wrote it
 * in every language, since a translation is no longer Cursor's words.
 */
// i18n-exempt: the vendor's own words, quoted
export const CURSOR_AUTOMATION_RULE =
  "Accessing the Service through automated or non-human means, whether through a bot, script, or otherwise";

/**
 * What the sign-in says before the person presses anything: what runs and
 * on which sign-in, the policy line quoted, what a breach can cost and that
 * an employer's plan follows its own agreement, then the two buttons.
 * Getters, so each read speaks the language the process speaks now.
 * Nothing starts until Sign in with Cursor.
 */
export const CURSOR_AGENT_SIGN_IN_WORDS = {
  get title() {
    return m.accountsCursorAgentWarningTitle();
  },
  sentencesAt(here: string = HERE.this): readonly string[] {
    return [
      m.accountsCursorAgentWarningRuns({ here }),
      m.accountsCursorAgentWarningSignIn(),
      m.accountsCursorAgentWarningRule({ rule: CURSOR_AUTOMATION_RULE }),
      m.accountsCursorAgentWarningSuspend(),
    ];
  },
  get sentences(): readonly string[] {
    return this.sentencesAt();
  },
  get policy() {
    return m.accountsCursorAgentLinkPolicy();
  },
  get terms() {
    return m.accountsCursorAgentLinkTerms();
  },
  get go() {
    return m.accountsCursorAgentSignInGo();
  },
  get notNow() {
    return m.accountsCursorAgentNotNow();
  },
};

/** The catalog entry's sign-in warning, read afresh on each use. */
export const CURSOR_AGENT_SIGN_IN_WARNING: SignInWarning = {
  get title() {
    return CURSOR_AGENT_SIGN_IN_WORDS.title;
  },
  get sentences() {
    return CURSOR_AGENT_SIGN_IN_WORDS.sentences;
  },
  get links() {
    return [
      { label: CURSOR_AGENT_SIGN_IN_WORDS.policy, url: CURSOR_ACCEPTABLE_USE_URL },
      { label: CURSOR_AGENT_SIGN_IN_WORDS.terms, url: CURSOR_TERMS_URL },
    ];
  },
  get go() {
    return CURSOR_AGENT_SIGN_IN_WORDS.go;
  },
  get notNow() {
    return CURSOR_AGENT_SIGN_IN_WORDS.notNow;
  },
};

/** The note beside the disabled Cursor chip while no program is installed. */
export function cursorAgentChipInstallNote(): string {
  return m.accountsCursorAgentInstallFirst();
}

/** The one sentence a computer with no Grok Build program shows. */
export function cursorAgentMissingText(here: string = HERE.this): string {
  return m.accountsCursorAgentMissing({ here });
}
