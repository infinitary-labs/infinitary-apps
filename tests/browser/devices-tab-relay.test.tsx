import type { DeviceAddresses, DeviceView } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { RELAY_WORDS, WAYS_WORDS } from "../../src/renderer/src/settings/devicesWords";
import { fakeBridge } from "./bridge";
import { ADDRESSES, button, gone, LISTED_AT, openDevices, shown, unansweredOf } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Over the internet in Settings -> Devices (docs/relay.md; design skill
 * components/devices/DevicesTab, "Over the internet"): off until the captain
 * names a relay they run, asked in place and answered from the keyboard,
 * then where this computer's way out to it stands and how many devices came
 * through it, with Turn off.
 */

const RELAY = "relay.example.com:47624";

/** A phone whose newest connection came through the relay. */
const PHONE: DeviceView = {
  id: "phone",
  kind: "view",
  name: "Kun's iPhone",
  pairedAt: LISTED_AT - 3_600_000,
  system: "ios",
  inReach: true,
  seenAt: LISTED_AT,
  throughRelay: true,
};

const withRelay = (relay: DeviceAddresses["relay"]): DeviceAddresses => ({
  ...ADDRESSES,
  ...(relay ? { relay } : {}),
});

test("a relay is turned on, followed and turned off from the keyboard", async () => {
  const home = freshHome();
  const bridge = fakeBridge(home);
  bridge.answer("inf:devices:list", [PHONE]);
  bridge.answer("inf:devices:addresses", ADDRESSES);
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer("inf:devices:relay:set", (at: string | null) =>
    withRelay(at ? { at, state: "connecting" } : undefined),
  );
  await openSize();
  await openWindow(bridge);
  await openDevices();
  const way = () => document.querySelector<HTMLElement>('[data-device-way="internet"]');
  const field = () => document.querySelector<HTMLInputElement>("#device-relay");

  // Section: off, it says so and offers Use a relay.
  {
    const row = await shown('[data-device-way="internet"][data-relay-state="off"]');
    expect(row.textContent).toContain(WAYS_WORDS.internet);
    expect(row.textContent).toContain(WAYS_WORDS.internetLine);
    expect(row.querySelector(".fm-devices-state")?.textContent).toBe(WAYS_WORDS.off);
  }

  // Section: Use a relay asks in place with the caret in its field; Escape asks nothing and
  // gives the focus back to Use a relay.
  {
    const use = button(way() as HTMLElement, RELAY_WORDS.use);
    use.focus();
    await userEvent.keyboard("{Enter}");
    const question = await shown("[data-device-relay-question]");
    expect(question.textContent).toContain(RELAY_WORDS.addressLabel);
    expect(question.textContent).toContain(RELAY_WORDS.addressHint);
    await expect.poll(() => document.activeElement).toBe(field());
    await userEvent.keyboard("{Escape}");
    await gone("[data-device-relay-question]");
    await expect
      .poll(() => document.activeElement)
      .toBe(button(way() as HTMLElement, RELAY_WORDS.use));
    expect(bridge.requests("inf:devices:relay:set")).toEqual([]);
    // Escape from a button in the question asks nothing too.
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement).toBe(field());
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement?.textContent).toBe(m.settingsDevicesCancel());
    await userEvent.keyboard("{Escape}");
    await gone("[data-device-relay-question]");
    await expect
      .poll(() => document.activeElement)
      .toBe(button(way() as HTMLElement, RELAY_WORDS.use));
  }

  // Section: Enter on something that is no address says so and sends nothing; a relay's
  // address turns it on.
  {
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement).toBe(field());
    await userEvent.keyboard("relay.example.com{Enter}");
    const alert = await shown('[data-device-relay-question] [role="alert"]');
    expect(alert.textContent).toBe(RELAY_WORDS.notAddress);
    expect(bridge.requests("inf:devices:relay:set")).toEqual([]);
    await userEvent.keyboard(":47624{Enter}");
    await gone("[data-device-relay-question]");
    expect(bridge.requests("inf:devices:relay:set")).toEqual([[RELAY]]);
    const row = await shown('[data-device-way="internet"][data-relay-state="connecting"]');
    expect(row.querySelector(".fm-devices-detail")?.textContent).toBe(RELAY);
    expect(row.textContent).toContain(m.settingsDevicesRelayConnecting());
    await expect
      .poll(() => document.activeElement)
      .toBe(button(way() as HTMLElement, RELAY_WORDS.turnOff));
  }

  // Section: the computer's way out follows the pushes: ready, with how many devices came
  // through it, and out of reach or refused in the warning tone.
  {
    bridge.push("inf:devices:addresses", withRelay({ at: RELAY, state: "ready" }));
    const ready = await shown('[data-device-way="internet"][data-relay-state="ready"]');
    expect(ready.textContent).toContain(m.settingsDevicesRelayReady());
    expect(ready.querySelector(".fm-devices-state")?.textContent).toBe(
      m.settingsDevicesWayCount({ count: 1 }),
    );
    expect(ready.querySelector(".fm-devices-dot")?.getAttribute("data-tone")).toBe("ok");
    bridge.push(
      "inf:devices:addresses",
      withRelay({ at: RELAY, state: "refused", refused: "not-allowed" }),
    );
    const refused = await shown('[data-device-way="internet"][data-relay-state="refused"]');
    expect(refused.textContent).toContain(m.settingsDevicesRelayNotAllowed());
    expect(refused.querySelector(".fm-devices-state")?.getAttribute("data-tone")).toBe("warn");
    bridge.push("inf:devices:addresses", withRelay({ at: RELAY, state: "unreachable" }));
    const lost = await shown('[data-device-way="internet"][data-relay-state="unreachable"]');
    expect(lost.textContent).toContain(m.settingsDevicesRelayUnreachable());
  }

  // Section: Turn off lets it go, and the focus stays on the row, on Use a relay.
  await userEvent.keyboard("{Enter}");
  await shown('[data-device-way="internet"][data-relay-state="off"]');
  expect(bridge.requests("inf:devices:relay:set")).toEqual([[RELAY], [null]]);
  await expect
    .poll(() => document.activeElement)
    .toBe(button(way() as HTMLElement, RELAY_WORDS.use));
  expect(unansweredOf(bridge)).toEqual([]);
});
