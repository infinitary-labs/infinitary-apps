import type { AccountView } from "@shared/accounts";
import { CLAUDE_PROVIDER_ID, type ProviderView } from "@shared/providers";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ProviderChips } from "./ConnectChips";

const CLAUDE: ProviderView = {
  id: CLAUDE_PROVIDER_ID,
  name: "Claude",
  tier: "subscription",
  authTypes: ["oauth"],
  connected: true,
  billedPerToken: false,
};

const ROW = {
  id: "acct_claude",
  providerId: CLAUDE_PROVIDER_ID,
  kind: "subscription_oauth",
  label: "Personal",
  enabled: true,
  pinned: true,
  connected: true,
  createdAt: 1,
} as AccountView;

// docs/subscriptions-tab.md: a computer that runs work takes another Claude account, unless it
// runs an older Infinitary, whose rows name no login. #1682 review: the local setup's row read as
// an older computer's.
it.each([
  { computer: "with the local setup alone", row: { ...ROW, localClaude: true }, takes: true },
  { computer: "with an older Infinitary", row: ROW, takes: false },
])("adds a Claude account on a work computer $computer: $takes", ({ row, takes }) => {
  const html = renderToStaticMarkup(
    <ProviderChips
      providers={[CLAUDE]}
      accounts={[row as AccountView]}
      busyProviderId={null}
      onConnect={() => {}}
      variant="foot"
      place="there"
      placeName="Mac mini"
    />,
  );
  const chip = html.match(/<button[^>]*data-connect-provider="anthropic-claude"[^>]*>/)?.[0];
  expect(chip).toBeDefined();
  expect(chip?.includes('aria-disabled="true"')).toBe(!takes);
});
