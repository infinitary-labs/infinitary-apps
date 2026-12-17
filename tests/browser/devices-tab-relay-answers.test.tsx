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
 * while the network comes stays as it was, a Turn off or Turn on the
 * computer does not take says so and keeps the focus where it was asked,
 * the focus follows the row's own button through pushes and late answers,
 * and a late answer leaves a question opened since as it is.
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

const TABLET: DeviceView = { ...PHONE, id: "tablet", name: "Kun's iPad", system: "ios" };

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
  // Its answer is handed over in promise steps, all done before the next
  // task; a device pushed then draws after whatever that answer drew.
  await new Promise((done) => setTimeout(done, 0));
  bridge.push("inf:devices", [PHONE, TABLET]);
  await expect.poll(() => document.body.textContent?.includes(TABLET.name)).toBe(true);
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

  // Section: a push that swaps Turn off for Use a relay while it holds the
  // focus keeps the focus on the row's button.
  bridge.push("inf:devices:addresses", ADDRESSES);
  await shown('[data-device-way="internet"][data-relay-state="off"]');
  await expect.poll(() => document.activeElement?.textContent).toBe(RELAY_WORDS.use);

  // Section: a Turn on this computer does not take keeps the question, with
  // the focus in its field.
  await userEvent.keyboard("{Enter}");
  await shown("[data-device-relay-question]");
  await userEvent.keyboard(`${RELAY}{Enter}`);
  const refused = await shown('[data-device-relay-question] [role="alert"]');
  expect(refused.textContent).toBe(RELAY_WORDS.notSaved);
  await expect.poll(() => document.activeElement?.id).toBe("device-relay");

  // Section: Escape while Turn on waits puts the focus on Use a relay at
  // once; the answer after it reopens nothing and leaves the focus where
  // the person went meanwhile.
  let late: (addresses: DeviceAddresses) => void = () => {};
  bridge.answer(
    "inf:devices:relay:set",
    () => new Promise<DeviceAddresses>((resolve) => (late = resolve)),
  );
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:devices:relay:set").length).toBe(4);
  await userEvent.keyboard("{Escape}");
  await gone("[data-device-relay-question]");
  await expect.poll(() => document.activeElement?.textContent).toBe(RELAY_WORDS.use);
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  const went = document.activeElement;
  expect(went?.textContent).not.toBe(RELAY_WORDS.use);
  late(withRelay({ at: RELAY, state: "ready" }));
  await shown('[data-device-way="internet"][data-relay-state="ready"]');
  // Its answer is drawn before the save hands back; the next device push
  // draws after whatever the save then did to the focus.
  await new Promise((done) => setTimeout(done, 0));
  bridge.push("inf:devices", [PHONE]);
  await expect.poll(() => document.body.textContent?.includes(TABLET.name)).toBe(false);
  expect(document.activeElement).toBe(went);
  expect(document.querySelector("[data-device-relay-question]")).toBeNull();

  // Section: Escape while Turn on waits, after a push already drew the relay
  // on, puts the focus on Turn off at once, and the answer leaves it where
  // the person went meanwhile.
  bridge.push("inf:devices:addresses", ADDRESSES);
  const offAgain = await shown('[data-device-way="internet"][data-relay-state="off"]');
  button(offAgain, RELAY_WORDS.use).focus();
  await userEvent.keyboard("{Enter}");
  await shown("[data-device-relay-question]");
  await userEvent.keyboard(`${RELAY}{Enter}`);
  await expect.poll(() => bridge.requests("inf:devices:relay:set").length).toBe(5);
  const onWhileWaiting = late;
  bridge.push("inf:devices:addresses", withRelay({ at: RELAY, state: "ready" }));
  await shown('[data-device-way="internet"][data-relay-state="ready"]');
  await userEvent.keyboard("{Escape}");
  await gone("[data-device-relay-question]");
  await expect.poll(() => document.activeElement?.textContent).toBe(RELAY_WORDS.turnOff);
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  const wentAgain = document.activeElement;
  expect(wentAgain?.textContent).not.toBe(RELAY_WORDS.turnOff);
  onWhileWaiting(withRelay({ at: RELAY, state: "ready" }));
  await new Promise((done) => setTimeout(done, 0));
  bridge.push("inf:devices", [PHONE, TABLET]);
  await expect.poll(() => document.body.textContent?.includes(TABLET.name)).toBe(true);
  expect(document.activeElement).toBe(wentAgain);

  // Section: an answer to a question put away leaves a question opened
  // since as it is, with what was typed and the focus.
  bridge.push("inf:devices:addresses", ADDRESSES);
  const offOnce = await shown('[data-device-way="internet"][data-relay-state="off"]');
  button(offOnce, RELAY_WORDS.use).focus();
  await userEvent.keyboard("{Enter}");
  await shown("[data-device-relay-question]");
  await userEvent.keyboard(`${RELAY}{Enter}`);
  await expect.poll(() => bridge.requests("inf:devices:relay:set").length).toBe(6);
  const earlier = late;
  await userEvent.keyboard("{Escape}");
  await gone("[data-device-relay-question]");
  await expect.poll(() => document.activeElement?.textContent).toBe(RELAY_WORDS.use);
  await userEvent.keyboard("{Enter}");
  await shown("[data-device-relay-question]");
  await userEvent.keyboard("relay.other.net:1");
  earlier(withRelay({ at: RELAY, state: "ready" }));
  await new Promise((done) => setTimeout(done, 0));
  bridge.push("inf:devices", [PHONE]);
  await expect.poll(() => document.body.textContent?.includes(TABLET.name)).toBe(false);
  const reopened = document.querySelector<HTMLInputElement>("#device-relay");
  expect(reopened?.value).toBe("relay.other.net:1");
  expect(document.activeElement).toBe(reopened);
  await userEvent.keyboard("{Escape}");
  await gone("[data-device-relay-question]");
  expect(unansweredOf(bridge)).toEqual([]);
});
