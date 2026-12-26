import type { AccountView } from "@shared/accounts";
import * as m from "@shared/i18n/messages.generated";
import type { ProviderView } from "@shared/providers";
import { MISTRAL_VIBE_PROVIDER_ID } from "@shared/providers";
import { MISTRAL_VIBE_INSTALL_URL } from "@shared/vibe";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProviderChips } from "./ConnectChips";
import { SignInStep } from "./SignInStep";

// INA-3 asks the Vibe chip to say when `vibe-acp` is missing on this computer,
// link Mistral's install page, and show the browser sign-in prompt and URL.
// A stand-in provider view carries the same `unavailable` data the core sends.

const noop = () => {};

const VIBE: ProviderView = {
  id: MISTRAL_VIBE_PROVIDER_ID,
  name: "Mistral Vibe",
  tier: "subscription",
  authTypes: [],
  unavailable: {
    note: m.accountsVibeNotInstalled(),
    detail: m.accountsVibeMissing({ here: "this computer" }),
    link: { label: m.accountsVibeInstallLink(), url: MISTRAL_VIBE_INSTALL_URL },
  },
  connected: false,
  billedPerToken: false,
};

const CLAUDE: ProviderView = {
  id: "anthropic-claude",
  name: "Claude",
  tier: "subscription",
  authTypes: ["oauth"],
  connected: false,
  billedPerToken: false,
};

const ACCOUNT: AccountView = {
  id: "acct_vibe",
  providerId: MISTRAL_VIBE_PROVIDER_ID,
  kind: "subscription_oauth",
  label: "Personal",
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
};

function chip(html: string): string {
  const match = html.match(/<button[^>]*data-connect-provider="mistral-vibe"[^>]*>.*?<\/button>/);
  if (!match) throw new Error(`no Mistral Vibe chip in ${html}`);
  return match[0];
}

const decoded = (text: string) => text.replaceAll("&#x27;", "'");

describe("the Mistral Vibe chip", () => {
  it("stays greyed out with its reason and install link when vibe-acp is missing", () => {
    const html = renderToStaticMarkup(
      <ProviderChips
        providers={[CLAUDE, VIBE]}
        accounts={[]}
        busyProviderId={null}
        onConnect={noop}
        variant="foot"
      />,
    );
    const vibe = chip(html);
    expect(vibe).toContain('aria-disabled="true"');
    expect(decoded(vibe)).toContain(m.accountsVibeMissing({ here: "this computer" }));
    expect(html).toContain(`data-connect-install="${MISTRAL_VIBE_PROVIDER_ID}"`);
    expect(html).toContain(`href="${MISTRAL_VIBE_INSTALL_URL}"`);
    expect(html).toContain(m.accountsVibeInstallLink());
    const crew = html.indexOf('data-connect-group="crew"');
    expect(crew).toBeGreaterThan(-1);
    expect(html.indexOf(`data-connect-provider="${MISTRAL_VIBE_PROVIDER_ID}"`)).toBeGreaterThan(
      crew,
    );
  });

  it("names another computer when that computer lacks vibe-acp", () => {
    const html = renderToStaticMarkup(
      <ProviderChips
        providers={[VIBE]}
        accounts={[]}
        busyProviderId={null}
        onConnect={noop}
        variant="foot"
        place="there"
        placeName="Mac mini"
      />,
    );
    expect(decoded(chip(html))).toContain(m.accountsVibeMissing({ here: "Mac mini" }));
  });

  it("offers browser sign-in with no key question, and adds another account after one connects", () => {
    const html = renderToStaticMarkup(
      <ProviderChips
        providers={[{ ...VIBE, authTypes: ["oauth"] }]}
        accounts={[ACCOUNT]}
        busyProviderId={null}
        onConnect={noop}
        variant="foot"
      />,
    );
    expect(chip(html)).not.toContain('aria-disabled="true"');
    expect(chip(html)).toContain(m.accountsConnectAddAnother({ provider: "Mistral Vibe" }));
  });

  it("shows Vibe's browser sign-in prompt and link in the sign-in step", () => {
    const url = "https://console.mistral.ai/sign-in?attempt=stand-in";
    const html = renderToStaticMarkup(
      <SignInStep
        flow={{
          key: MISTRAL_VIBE_PROVIDER_ID,
          providerId: MISTRAL_VIBE_PROVIDER_ID,
          notice: {
            providerId: MISTRAL_VIBE_PROVIDER_ID,
            kind: "auth_url",
            message: m.accountsVibeSignInPrompt(),
            url,
          },
        }}
        providerName="Mistral Vibe"
        onAnswer={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain(m.accountsVibeSignInPrompt());
    expect(html).toContain(url);
    expect(html).toContain(m.accountsConnectCopyAddress());
  });
});
