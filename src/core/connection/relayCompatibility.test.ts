import { type DeviceView, deviceAddressesSchema, deviceViewSchema } from "@shared/devices";
import { HOME_ROUTES_LIVE } from "@shared/standby";
import { afterEach, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";
import { startRelay } from "./relayServer";

const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

// A home's relay (`home-relay`): a desktop from before reads where devices find a home
// and the device list strictly, so it is never answered or pushed `relay` or
// `throughRelay`, and keeps reading both; a view naming the change reads them.
it("leaves the relay and who came through it out of what a view without the change reads", async () => {
  const addresses = {
    addresses: [{ address: "192.168.1.20", network: "local" as const }],
    chosen: null,
    current: "192.168.1.20",
    relay: { at: "relay.example.com:47624", state: "ready" as const },
  };
  const phone: DeviceView = {
    id: "phone",
    kind: "view",
    name: "Kun's iPhone",
    pairedAt: 1,
    system: "ios",
    inReach: true,
    throughRelay: true,
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (
        channel === "inf:devices:addresses" ||
        channel === "inf:devices:address:set" ||
        channel === "inf:devices:relay:set" ||
        channel === "inf:devices:added-address:add" ||
        channel === "inf:devices:added-address:remove"
      )
        return addresses;
      if (channel === "inf:devices:list") return [phone];
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  // A view that knows addresses a window gives its home, though not the relay.
  const older = await connectClient(grant, { changes: ["home-added-addresses"] });
  const current = await connectClient(grant, { changes: ["home-added-addresses", "home-relay"] });
  const olderAddresses = deviceAddressesSchema.omit({ relay: true });
  const olderDevice = deviceViewSchema.omit({ throughRelay: true });
  const { relay: _relay, ...without } = addresses;
  const { throughRelay: _through, ...phoneWithout } = phone;

  expect(olderAddresses.parse(await older.invoke("inf:devices:addresses", []))).toEqual(without);
  expect(
    olderAddresses.parse(await older.invoke("inf:devices:relay:set", ["relay.example.com:47624"])),
  ).toEqual(without);
  for (const channel of [
    "inf:devices:added-address:add",
    "inf:devices:added-address:remove",
  ] as const)
    expect(olderAddresses.parse(await older.invoke(channel, ["203.0.113.9:47600"]))).toEqual(
      without,
    );
  expect(
    (await older.invoke("inf:devices:list", [])).map((device) => olderDevice.parse(device)),
  ).toEqual([phoneWithout]);
  expect(await current.invoke("inf:devices:addresses", [])).toEqual(addresses);
  expect(await current.invoke("inf:devices:list", [])).toEqual([phone]);

  at.events.emit("inf:devices:addresses", addresses);
  const pushed = await older.push((push) => push.channel === "inf:devices:addresses");
  expect(olderAddresses.parse(pushed.payload)).toEqual(without);
  expect((await current.push((push) => push.channel === "inf:devices:addresses")).payload).toEqual(
    addresses,
  );
  at.events.emit("inf:devices", [phone]);
  const listed = await older.push((push) => push.channel === "inf:devices");
  expect((listed.payload as unknown[]).map((device) => olderDevice.parse(device))).toEqual([
    phoneWithout,
  ]);
  await older.close();
  await current.close();
});

it("names the relay in the welcome and the routes push only to a device naming the change", async () => {
  const relay = await startRelay({ host: "127.0.0.1", port: await claimedPort(), log: () => {} });
  stops.push(() => relay.close());
  const at = await home({ relayWaits: { retryMs: [20], lineMs: 2_000, pingMs: 60_000 } });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: [] });
  const current = await connectClient(grant, { changes: ["home-relay"] });
  const routes = (client: typeof older) =>
    client.lives
      .filter((live) => live.channel === HOME_ROUTES_LIVE)
      .map((live) => live.payload as { addresses: string[]; relay?: string });

  at.pairing.relay.set(relay.at);
  await expect.poll(() => routes(current).at(-1)?.relay).toBe(relay.at);
  await expect.poll(() => routes(older).length).toBeGreaterThan(0);
  expect(routes(older).every((said) => !("relay" in said))).toBe(true);

  const olderAgain = await connectClient(grant, { changes: [] });
  const currentAgain = await connectClient(grant, { changes: ["home-relay"] });
  expect(olderAgain.welcome.relay).toBeUndefined();
  expect(currentAgain.welcome.relay).toBe(relay.at);
  for (const client of [older, current, olderAgain, currentAgain]) await client.close();
});
