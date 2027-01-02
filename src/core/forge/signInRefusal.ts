import type { OpenEffect } from "@shared/cards";
import { HERE } from "@shared/deviceNames";
import { FORGE_CLI_WORDS, notSignedInText } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import { blockPlace, type ProjectBlock, projectBlockText } from "@shared/projectBlocks";
import { unlockSignIn, unopenedSignInFact } from "@shared/unopenedSignIn";

/**
 * "Not signed in to <host>" as an OUTCOME with ways out (git integration
 * PR 1.2), the way a close refusal (`SettleRefusal`) and a crew hold
 * (`orchestrator/holds.ts`) are: the host does not raise a card for it -
 * the Firstmate raises one decision in its own words - but the host names
 * the typed ways, so the card carries them as they are:
 *
 * - open Secrets, first and only when this computer keeps the sign-in and
 *   could not open it: an unlock brings it back with no new sign-in;
 * - sign in: an `open` effect that lands on Settings -> Projects with the
 *   host's sign-in already started, so the code is on screen;
 * - keep it on this Mac: `app_change project-settings delivery local-only`, the
 *   captain's standing other way out - a forge is never required, and once
 *   a project is kept here nothing asks for a sign-in for it again. Only
 *   offered where there is a project to keep.
 */

export type SignInWay = { label: string } & (
  | { effect: OpenEffect }
  | { tool: "app_change"; args: Record<string, unknown> }
);

export type SignInRefusal = {
  refused: "not-signed-in" | "organization-blocks";
  host: string;
  /** With `organization-blocks`: the organization the host named, and the host's page that ends it. */
  organization?: string;
  page?: string;
  ways: SignInWay[];
  text: string;
};

export function signInWays(input: { host: string; name: string; repoId?: string }): SignInWay[] {
  return [
    {
      label: `Sign in to ${input.name}`,
      effect: { kind: "open", target: "projects", signIn: input.host },
    },
    ...(input.repoId
      ? [
          {
            label: `Keep it on ${HERE.this}`,
            tool: "app_change" as const,
            args: {
              action: "project-settings",
              value: { repoId: input.repoId, changes: { delivery: "local-only" } },
              evidence: `Keep it on ${HERE.this}`,
            },
          },
        ]
      : []),
  ];
}

/**
 * The host named an organization that stops a sign-in that works elsewhere
 * (docs/forge.md, "An organization that blocks the app"). Its page is where
 * a person ends it, in their own browser. GitHub CLI is the way around an
 * organization that has not approved the app, taken only when the person
 * chooses it; single sign-on asks GitHub CLI's sign-in too, so it is not
 * offered there.
 */
export function blockRefusal(block: ProjectBlock, context: string): SignInRefusal {
  const place = blockPlace(block);
  // i18n-exempt: a refusal served to the first mate, which stays English
  const ends =
    block.kind === "sso"
      ? `The captain signs in to the organization at ${block.page}, which works for an hour, then try again.`
      : `One of its owners can approve Infinitary at ${block.page}, where a member can ask them to. The other way, only if the captain chooses it, is ${FORGE_CLI_WORDS.use} in Settings, Integrations.`;
  return {
    refused: "organization-blocks",
    host: block.host,
    organization: block.organization,
    page: block.page,
    ways:
      block.kind === "sso"
        ? []
        : [
            {
              // i18n-exempt: a way out served to the first mate, which stays English
              label: `Open Integrations to use ${place} CLI`,
              effect: { kind: "open", target: "projects", signIn: block.host },
            },
          ],
    text: `${projectBlockText(block)} ${context} ${ends}`,
  };
}

/** A block as Add project's own refusal, in the person's words with the first mate's beside them. */
export function blockedProjectError(block: ProjectBlock, project: string): SignInRequiredError {
  const words = { host: blockPlace(block), organization: block.organization, page: block.page };
  return new SignInRequiredError(
    block.kind === "sso"
      ? m.settingsAddProjectSingleSignOn(words)
      : m.settingsAddProjectNotApproved(words),
    // i18n-exempt: a refusal served to the first mate, which stays English
    blockRefusal(block, `${project} could not be added.`),
  );
}

export function signInRefusal(input: {
  host: string;
  name: string;
  repoId?: string;
  /** What could not be done without it, after the fact. */
  context?: string;
  /** The computer that keeps this sign-in and could not open it (`Forge.signInUnopened`). */
  unopened?: string | undefined;
}): SignInRefusal {
  const fact = input.unopened
    ? unopenedSignInFact(input.name, input.host, input.unopened)
    : notSignedInText(input.name, input.host);
  const text = input.context ? `${fact}: ${input.context}` : `${fact}.`;
  return {
    refused: "not-signed-in",
    host: input.host,
    // Unlocking comes first: the sign-in is on file, and a new one is the other way.
    ways: input.unopened ? [OPEN_SECRETS, ...signInWays(input)] : signInWays(input),
    text: input.unopened ? `${text} ${unlockSignIn()}` : text,
  };
}

const OPEN_SECRETS: SignInWay = {
  // i18n-exempt: a way out served to the first mate, which stays English
  label: "Open Secrets to unlock it",
  effect: { kind: "open", target: "settings", section: "secrets" },
};

/** Carries the same sign-in fact to callers without replacing their surface's words. */
export class SignInRequiredError extends Error {
  constructor(
    message: string,
    readonly refusal: SignInRefusal,
  ) {
    super(message);
    this.name = "SignInRequiredError";
  }
}

/**
 * The refusal as it rides a tool result or a wake: the sentence, then the
 * ways as a fenced JSON block - the one format every refusal with ways uses
 * (`renderHold`, `wakeOnSettle`).
 */
export function renderSignInRefusal(refusal: SignInRefusal): string {
  const { text, ...structured } = refusal;
  return `${text}\n\`\`\`json\n${JSON.stringify(structured, null, 2)}\n\`\`\``;
}
