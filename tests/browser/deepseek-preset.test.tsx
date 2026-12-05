import * as m from "@shared/i18n/messages.generated";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { ProviderChips } from "../../src/renderer/src/accounts/ConnectChips";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";

// Intent: the captain's ask behind SCR-86's successor - a native DeepSeek
// option among the Intelligence settings' ways to add an account, whose chip
// opens the connection form with the subscription's own address, Anthropic
// Messages protocol, x-dsh-auth-token header and models already filled in,
// each line still editable, so the person only pastes a token or key.

test("the DeepSeek chip opens the connection form filled in for DeepSeek's subscription", async () => {
  const bridge = fakeBridge({ "inf:accounts:custom:profiles": [] });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  root.render(
    <ProviderChips
      providers={[]}
      accounts={[]}
      busyProviderId={null}
      onConnect={() => {}}
      variant="foot"
    />,
  );
  try {
    const chip = await shown("[data-connect-deepseek]");
    expect(chip.innerText).toContain("DeepSeek");
    await userEvent.click(chip);

    const dialog = await shown('[role="dialog"][aria-label="DeepSeek"]');
    expect(dialog.querySelector("h3")?.innerText).toBe(
      m.accountsCustomApiAddNamedTitle({ name: "DeepSeek" }),
    );
    const hint = dialog.querySelector<HTMLElement>("[data-custom-preset]");
    expect(hint?.innerText).toBe(m.accountsConnectDeepSeekIntro());
    const field = (tail: string) => dialog.querySelector<HTMLInputElement>(`input[id$="${tail}"]`);
    expect(field("-label")?.value).toBe("DeepSeek");
    expect(field("-address")?.value).toBe("https://api.deepseek.com/anthropic");
    expect(dialog.querySelector<HTMLSelectElement>('select[id$="-protocol"]')?.value).toBe(
      "anthropic-messages",
    );
    expect(field("-header-name-0")?.value).toBe("x-dsh-auth-token");
    expect(field("-header-value-0")?.value).toBe("");
    const rows = [...dialog.querySelectorAll("[data-custom-model-row]")].map((row) =>
      row.getAttribute("data-custom-model-row"),
    );
    expect(rows).toEqual([
      "deepseek-flash",
      "deepseek-v4-pro",
      "deepseek-v4-flash",
      "deepseek-v4-flash-vision-exp",
    ]);
    // Nothing was sent and nothing was saved: the only request is the
    // form's own capability-profile read.
    expect(bridge.unanswered).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
  }
});
