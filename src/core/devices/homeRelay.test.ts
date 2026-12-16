import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type DeviceGrant, deviceGrantSchema } from "@shared/devices";
import { afterEach, describe, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startRelay } from "../connection/relayServer";
import { dialHome } from "./dial";
import { HomeLink } from "./homeLink";
import { writeHomeNumber } from "./homeNumber";
import { createKeyIdentity, loadOrCreateHomeIdentity } from "./identity";
import { HOME_RELAY_FILE, JoinedHome } from "./joinedHome";

/**
 * A device keeps the relay its home names (docs/relay.md, "On a device"):
 * the welcome and the routes push say where it is, the device keeps it
 * beside its grant in a file of its own, so `home.json` reads as an older
 * version knows it, and lets it go when the home keeps none.
 */

const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

const until = (check: () => boolean) =>
  expect.poll(check, { timeout: 8_000, interval: 10 }).toBe(true);

function follow(grant: DeviceGrant) {
  const dir = scratchDir("infinitary-relay-joined-");
  const joined = new JoinedHome(dir, () => {});
  joined.join(grant, 1);
  const link = new HomeLink({
    grant,
    dial: (dialing, reached) => dialHome(dialing, { reached, relay: null }),
    onRoutes: (routes) => joined.routes(routes.at, routes.also, routes.relay),
    onPush: () => {},
    retryMs: [20],
    pingMs: 60_000,
  });
  stops.push(() => link.close());
  link.start();
  return { dir, joined, link };
}

describe("a device keeps the relay its home names", () => {
  it("beside its grant from the welcome, and lets it go when the home keeps none", async () => {
    const relay = await startRelay({ host: "127.0.0.1", port: await claimedPort(), log: () => {} });
    stops.push(() => relay.close());
    const at = await home({ relayWaits: { retryMs: [20], lineMs: 2_000, pingMs: 60_000 } });
    at.pairing.relay.set(relay.at);
    const grant = await at.join("view");

    const device = follow(grant);
    await until(() => device.joined.read()?.grant.relay === relay.at);
    // The grant's own file reads as a version that knows no relay reads it.
    const saved = JSON.parse(readFileSync(join(device.dir, "home.json"), "utf8")).grant;
    expect(deviceGrantSchema.omit({ also: true, relay: true }).strict().parse(saved)).toEqual(
      grant,
    );
    expect(JSON.parse(readFileSync(join(device.dir, HOME_RELAY_FILE), "utf8"))).toEqual({
      version: 1,
      deviceId: grant.deviceId,
      relay: relay.at,
    });

    // Turned off at the home: the routes push names none, and the device keeps none.
    at.pairing.relay.set(null);
    await until(() => device.joined.read()?.grant.relay === undefined);
    expect(existsSync(join(device.dir, HOME_RELAY_FILE))).toBe(false);
    expect(device.link.state().contact).toBe("in-reach");
  });

  it("names no address the home answered at when its connection came through the relay", async () => {
    const relay = await startRelay({ host: "127.0.0.1", port: await claimedPort(), log: () => {} });
    stops.push(() => relay.close());
    const at = await home({ relayWaits: { retryMs: [20], lineMs: 2_000, pingMs: 60_000 } });
    at.pairing.relay.set(relay.at);
    const grant = await at.join("view");
    await until(() => at.pairing.addresses().relay?.state === "ready");

    // Nothing listens at the grant's own address, so only the relay reaches the home.
    const device = follow({ ...grant, at: "127.0.0.1:1", relay: relay.at });
    await until(() => device.link.state().contact === "in-reach");
    expect(device.link.reachedAddress()).toBeNull();
  });

  it("keeps the saved relay when routes name none, and drops it only on a null", async () => {
    const at = await home();
    const grant = await at.join("view");
    const joined = new JoinedHome(scratchDir("infinitary-relay-kept-"), () => {});
    joined.join({ ...grant, relay: "relay.example.net:7443" }, 1);

    // A routes change from a caller that knows no relay moves the addresses alone.
    joined.routes("192.0.2.20:7300", []);
    expect(joined.read()?.grant).toMatchObject({
      at: "192.0.2.20:7300",
      relay: "relay.example.net:7443",
    });

    joined.routes("192.0.2.20:7300", [], null);
    expect(joined.read()?.grant.relay).toBeUndefined();
  });

  it("lets the relay go once the work's home moves to this computer", () => {
    const home = scratchDir("infinitary-relay-move-");
    const devices = join(home, "devices");
    const pin = loadOrCreateHomeIdentity(devices).pin;
    writeHomeNumber(devices, 3);
    const own = createKeyIdentity("Paired work computer");
    const store = new JoinedHome(join(home, "work"));
    store.join(
      {
        kind: "mac",
        at: "192.0.2.20:47623",
        deviceId: "mini",
        homeKey: pin,
        key: own.key,
        cert: own.cert,
        relay: "relay.example.net:7443",
      },
      1000,
    );
    expect(existsSync(join(home, "work", HOME_RELAY_FILE))).toBe(true);

    store.moveWorkHere({ to: "mini", homeNumber: 3 }, 47623);
    expect(store.read()?.grant).toMatchObject({ at: "127.0.0.1:47623" });
    expect(store.read()?.grant.relay).toBeUndefined();
    expect(existsSync(join(home, "work", HOME_RELAY_FILE))).toBe(false);
  });

  it("lets the relay go once this computer's own first mate takes the work over", () => {
    const dir = scratchDir("infinitary-relay-took-over-");
    const own = createKeyIdentity("Paired work computer");
    const store = new JoinedHome(dir);
    store.join(
      {
        kind: "mac",
        at: "192.0.2.20:47623",
        also: ["198.51.100.4:47623"],
        deviceId: "mini",
        homeKey: createKeyIdentity("home").pin,
        key: own.key,
        cert: own.cert,
        relay: "relay.example.net:7443",
      },
      1000,
    );

    store.tookOverHere("127.0.0.1:47623");
    expect(store.read()?.grant).toMatchObject({ at: "127.0.0.1:47623", deviceId: "mini" });
    expect(store.read()?.grant.also).toBeUndefined();
    expect(store.read()?.grant.relay).toBeUndefined();
    expect(existsSync(join(dir, HOME_RELAY_FILE))).toBe(false);
  });
});
