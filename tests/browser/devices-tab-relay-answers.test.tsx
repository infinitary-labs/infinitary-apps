import type { DeviceAddresses, DeviceView } from "@shared/devices";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { RELAY_WORDS } from "../../src/renderer/src/settings/devicesWords";
import { fakeBridge } from "./bridge";
import { ADDRESSES, button, gone, LISTED_AT, openDevices, shown, unansweredOf } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Over the internet in Settings -> Devices as this computer answers it
 * (docs/relay.md, "Settings -> Devices"): offered too where the computer
 * has no address of its own on a network, an answer, the first one too,
 * that comes after a newer push draws nothing over it, a question open
 * while the network comes stays as it was, and a Turn off the computer does
 * not take says so on the row and keeps the focus.
 */

const RELAY = "relay.example.com:47624";

const withRelay = (relay: DeviceAddresses["relay"]): DeviceAddresses => ({
  ...ADDRESSES,
  ...(relay ? { relay } : {}),
});

/** A paired phone: the ways in are drawn once something is paired. */
const PHONE: DeviceView = {
  id: "phone",
  kind: "view",
  name: "Kun's iPhone",
  pairedAt: LISTED_AT - 3_600_000,
  system: "ios",
  inReach: false,
  seenAt: LISTED_AT,
};

const state = () =>
  document.querySelector('[data-device-way="internet"]')?.getAttribute("data-relay-state");

test("the relay row follows this computer's answers and pushes in their order", async () => {
  const home = freshHome();
  const bridge = fakeBridge(home);
  let answer: (addresses: DeviceAddresses) => void = () => {};
  const first: ((addresses: DeviceAddresses) => void)[] = [];
  bridge.answer("inf:devices:list", [PHONE]);
  bridge.answer(
    "inf:devices:addresses",
    () => new Promise<DeviceAddresses>((resolve) => first.push(resolve)),
  );
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer(
    "inf:devices:relay:set",
    () => new Promise<DeviceAddresses>((resolve) => (answer = resolve)),
  );
  await openSize();
  await openWindow(bridge);
  await openDevices();

  // Section: with no address of its own on a network, the computer still offers a relay.
  await expect.poll(() => first.length).toBeGreaterThan(0);
  bridge.push("inf:devices:addresses", { ...ADDRESSES, addresses: [], current: null });
  const row = await shown('[data-device-way="internet"][data-relay-state="off"]');
  expect(button(row, RELAY_WORDS.use)).toBeTruthy();

  // Section: the first answer, older than that push, draws nothing over it.
  for (const resolve of first) resolve(withRelay({ at: RELAY, state: "ready" }));
  await new Promise((done) => setTimeout(done, 100));
  expect(state()).toBe("off");
  expect(document.querySelector('[data-device-way="local"]')).toBeNull();

  // Section: a question open while the network comes keeps what was typed, and the focus.
  button(await shown('[data-device-way="internet"]'), RELAY_WORDS.use).click();
  await shown("[data-device-relay-question]");
  await userEvent.keyboard("relay.exa");
  bridge.push("inf:devices:addresses", ADDRESSES);
  await shown('[data-device-way="local"]');
  const field = document.querySelector<HTMLInputElement>("#device-relay");
  expect(field?.value).toBe("relay.exa");
  expect(document.activeElement).toBe(field);
  await userEvent.keyboard("{Escape}");
  await gone("[data-device-relay-question]");

  // Section: a push that came after Turn on was asked is newer than its answer.
  bridge.push("inf:devices:addresses", ADDRESSES);
  await shown('[data-device-way="local"]');
  const off = await shown('[data-device-way="internet"]');
  button(off, RELAY_WORDS.use).click();
  await shown("[data-device-relay-question]");
  await userEvent.keyboard(`${RELAY}{Enter}`);
  await expect.poll(() => bridge.requests("inf:devices:relay:set")).toEqual([[RELAY]]);
  bridge.push("inf:devices:addresses", withRelay({ at: RELAY, state: "ready" }));
  await shown('[data-device-way="internet"][data-relay-state="ready"]');
  answer(withRelay({ at: RELAY, state: "connecting" }));
  await gone("[data-device-relay-question]");
  expect(state()).toBe("ready");

  // Section: a Turn off this computer does not take says so on the row, the
  // relay stays, and the focus is back on Turn off to try again.
  bridge.answer("inf:devices:relay:set", () => {
    throw new Error("not taken");
  });
  const ready = await shown('[data-device-way="internet"][data-relay-state="ready"]');
  button(ready, RELAY_WORDS.turnOff).focus();
  await userEvent.keyboard("{Enter}");
  const alert = await shown('[data-device-way="internet"] [role="alert"]');
  expect(alert.textContent).toBe(RELAY_WORDS.notSaved);
  expect(state()).toBe("ready");
  await expect.poll(() => document.activeElement?.textContent).toBe(RELAY_WORDS.turnOff);
  expect(bridge.requests("inf:devices:relay:set")).toEqual([[RELAY], [null]]);
  expect(unansweredOf(bridge)).toEqual([]);
});
