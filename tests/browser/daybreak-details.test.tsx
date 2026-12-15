import type { AccountView } from "@shared/accounts";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { DaybreakDetails } from "../../src/renderer/src/settings/DaybreakDetails";

const account: AccountView = {
  id: "acct_work",
  providerId: "openai-codex",
  kind: "subscription_oauth",
  label: "Work",
  enabled: false,
  connected: false,
  pinned: false,
  createdAt: 1796256000000,
  daybreak: { enabled: true, available: true, discovery: { readings: [] } },
};

// The accepted specification requires keyboard access and distinguishes an opt-in from provider confirmation.
test("opens status by keyboard, updates to an unconfirmed reply, and closes without losing focus", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    root.render(<DaybreakDetails account={account} />);
    await expect.poll(() => host.querySelector("button")).not.toBeNull();
    const button = host.querySelector("button");
    if (!button) throw new Error("The disclosure must expose its keyboard control.");
    button.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => button.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("Blue selected; each request still needs confirmation.");
    expect(host.textContent).toContain("No request status is available.");
    expect(host.textContent).toContain("Advertised programs do not confirm access.");
    expect(host.textContent).not.toContain("Blue confirmed for this request.");

    root.render(
      <DaybreakDetails
        account={{
          ...account,
          daybreak: {
            enabled: true,
            available: true,
            last: {
              requestId: "a39023c7-8d3b-4b45-9880-72307eb7c5b1",
              accountId: account.id,
              model: { provider: "openai-codex", id: "gpt-6.2-sol" },
              requested: true,
              sent: true,
              reported: "standard",
              phase: "unconfirmed",
              failure: "unconfirmed",
            },
            discovery: { readings: [] },
          },
        }}
      />,
    );
    await expect
      .poll(() => host.textContent)
      .toContain("This response did not confirm Daybreak Blue.");
    expect([...host.querySelectorAll("dt")].map((row) => row.textContent)).toEqual([
      "Requested",
      "Sent",
      "Provider reported",
    ]);
    expect([...host.querySelectorAll("dd")].map((row) => row.textContent)).toEqual([
      "Daybreak Blue",
      "Daybreak Blue",
      "standard",
    ]);
    expect(host.textContent).not.toContain("Blue confirmed for this request.");
    expect(document.activeElement).toBe(button);
    await userEvent.keyboard(" ");
    await expect.poll(() => button.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("dl")).toBeNull();
    expect(document.activeElement).toBe(button);
  } finally {
    root.unmount();
    host.remove();
  }
});
