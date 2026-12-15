import { accountViewSchema } from "@shared/accounts";
import { inLanguage } from "@shared/i18n/current";
import { deviceSignInsSchema } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { intelligencePage } from "./phonePages";

const account = accountViewSchema.parse({
  id: "acct_work",
  providerId: "openai-codex",
  kind: "subscription_oauth",
  label: "Work",
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
});
const now = Date.UTC(2026, 11, 10, 18);
const last = {
  requestId: "request-work",
  accountId: account.id,
  model: { provider: "openai-codex", id: "gpt-6.2-sol" },
  requested: true,
  sent: true,
  reported: "standard",
  phase: "unconfirmed" as const,
  failure: "unconfirmed" as const,
};

// The account-setting specification requires the phone to mirror choice and outcome without a phone-only write control.
describe("Daybreak facts on the read-only phone Intelligence page", () => {
  it.each(["home", "worker"] as const)(
    "keeps the %s account's saved choice distinct from a stopped request",
    (place) => {
      const selected = accountViewSchema.parse({
        ...account,
        daybreak: { available: true, enabled: true, last },
      });
      const remote = deviceSignInsSchema.parse({
        deviceId: "worker",
        name: "Work computer",
        onThisMac: false,
        reach: "in-reach",
        asOf: now,
        signIns: { providers: [], accounts: [selected], quota: null },
      });
      const page = intelligencePage({
        accounts: place === "home" ? [selected] : [],
        devices: place === "worker" ? [remote] : [],
        providers: [],
        snapshot: null,
        firstmateAccount: null,
        home: "Home computer",
        now,
      });
      expect(page.groups.flatMap((group) => group.rows)[0]?.daybreak).toEqual({
        label: "Daybreak Blue details",
        choice: "Blue selected; each request still needs confirmation.",
        outcome:
          "This response did not confirm Daybreak Blue. Review this account’s Daybreak Blue setting before continuing.",
        failed: true,
        facts: [
          { label: "Requested", value: "Daybreak Blue" },
          { label: "Sent", value: "Daybreak Blue" },
          { label: "Provider reported", value: "standard" },
        ],
      });
    },
  );

  it("keeps the last confirmation after the saved choice is turned off", () => {
    const page = intelligencePage({
      accounts: [
        accountViewSchema.parse({
          ...account,
          daybreak: {
            available: true,
            enabled: false,
            last: { ...last, phase: "confirmed", reported: "daybreak_blue", failure: undefined },
          },
        }),
      ],
      devices: [],
      providers: [],
      snapshot: null,
      firstmateAccount: null,
      home: "Home computer",
      now,
    });
    expect(page.groups[0]?.rows[0]?.daybreak).toMatchObject({
      choice: "Off leaves the provider’s normal selection unchanged.",
      outcome: "Blue confirmed for this request.",
      failed: false,
      facts: [
        { label: "Requested", value: "Daybreak Blue" },
        { label: "Sent", value: "Daybreak Blue" },
        { label: "Provider reported", value: "daybreak_blue" },
      ],
    });
  });

  it("does not invent policy facts for an older owner or an unsupported account", () => {
    const page = intelligencePage({
      accounts: [
        account,
        { ...account, id: "acct_other", daybreak: { available: false, enabled: false } },
      ],
      devices: [],
      providers: [],
      snapshot: null,
      firstmateAccount: null,
      home: "Home computer",
      now,
    });
    expect(page.groups[0]?.rows.map((row) => row.daybreak)).toEqual([undefined, undefined]);
  });

  it("uses the phone's language for an enabled account with no request reading", () => {
    const page = inLanguage("de", () =>
      intelligencePage({
        accounts: [{ ...account, daybreak: { available: true, enabled: true } }],
        devices: [],
        providers: [],
        snapshot: null,
        firstmateAccount: null,
        home: "Home computer",
        now,
      }),
    );
    expect(page.groups[0]?.rows[0]?.daybreak?.facts).toEqual([]);
    expect(page.groups[0]?.rows[0]?.daybreak?.label).toBe("Daybreak-Blue-Details");
    expect(page.groups[0]?.rows[0]?.daybreak?.outcome).toBe("Kein Anfragestatus verfügbar.");
  });
});
