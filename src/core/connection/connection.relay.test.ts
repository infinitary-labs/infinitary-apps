import { rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { createServer, connect as dialTcp, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createServer as createTlsServer, type Server as TlsServer } from "node:tls";
import { gunzipSync } from "node:zlib";
import {
  CONNECTION_PATH,
  FETCH_APP_PATH,
  FETCH_APP_REFUSAL_STATUS,
  PAIR_PATH,
} from "@shared/connection";
import { parsePairingLink } from "@shared/devices";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { remoteAllowed } from "@shared/remoteAccess";
import { HOME_ROUTES_LIVE } from "@shared/standby";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { bundle } from "../../../tests/helpers/computerUpdateWorld";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  claimLink,
  dialHome,
  fetchFirstmate,
  HomeDialTimeoutError,
  HomeKeyMismatchError,
  homeSocketUrl,
  pinnedSocket,
} from "../devices/dial";
import { createKeyIdentity } from "../devices/identity";
import { createManagedPolicy } from "../policy/managedPolicy";
import { type Relay, startRelay } from "./relayServer";
import { readLines, relayLine } from "./relayWire";

/**
 * The relay end to end (docs/relay.md): the real pairing and connection over
 * a scratch folder, a relay on loopback, and a device written against the
 * wire alone. The home keeps its way out to the relay only while a relay is
 * set and something is paired; a device none of whose addresses answers
 * controls the home through it with the same pinned TLS; the relay copies
 * only ciphertext; and every impostor is refused as it is anywhere else.
 */

const WAITS = { retryMs: [20], lineMs: 2_000, pingMs: 60_000 };

const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

async function relay(
  port?: number,
  tap?: (from: "device" | "home", bytes: Buffer) => void,
): Promise<Relay> {
  const made = await startRelay({
    host: "127.0.0.1",
    port: port ?? (await claimedPort()),
    log: () => {},
    ...(tap ? { tap } : {}),
  });
  stops.push(() => made.close());
  return made;
}

/** A port nothing listens on: an address of the home's that does not answer from where the device is. */
async function nowhere(): Promise<string> {
  return `127.0.0.1:${await claimedPort()}`;
}

const until = (check: () => boolean) =>
  expect.poll(check, { timeout: 8_000, interval: 10 }).toBe(true);

/** What the home answers an upgrade on a socket already pinned to it. */
function upgradeStatus(socket: Socket, at: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(homeSocketUrl(at, CONNECTION_PATH), {
      createConnection: () => socket,
    });
    ws.once("unexpected-response", (_request, response) => {
      resolve(response.statusCode ?? 0);
      ws.terminate();
    });
    ws.once("open", () => {
      resolve(101);
      ws.terminate();
    });
    ws.once("error", reject);
  });
}

/** What the home answers a JSON POST on a socket already pinned to it. */
function postStatus(socket: Socket, at: string, path: string, sent: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(sent);
    const asked = httpsRequest(
      {
        host: "127.0.0.1",
        port: Number(at.split(":")[1]),
        method: "POST",
        path,
        headers: { "content-type": "application/json", "content-length": body.length },
        createConnection: () => socket,
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    asked.once("error", reject);
    asked.end(body);
  });
}

describe("the relay", () => {
  it("is kept only while a relay is set and something is paired, and says where it stands", async () => {
    const first = await relay();
    const at = await home({ relayWaits: WAITS });
    at.pairing.relay.set(first.at);
    // Nothing is paired: there is nothing to reach, so no way out is kept.
    expect(at.pairing.addresses().relay).toEqual({ at: first.at, state: "idle" });
    await at.connection.settled();
    expect(first.homes()).toEqual([]);

    const grant = await at.join("view");
    await until(() => at.pairing.addresses().relay?.state === "ready");
    expect(first.homes()).toEqual([grant.homeKey]);

    // The relay goes away and comes back at the same address: the home finds it again by itself.
    await first.close();
    await until(() => at.pairing.addresses().relay?.state === "unreachable");
    const again = await relay(first.port);
    await until(() => at.pairing.addresses().relay?.state === "ready");
    expect(again.homes()).toEqual([grant.homeKey]);

    // Turned off, the way out goes, and where devices find this computer names no relay.
    at.pairing.relay.set(null);
    await at.connection.settled();
    expect(at.pairing.addresses().relay).toBeUndefined();
    await until(() => again.homes().length === 0);
  });

  it("lets a computer none of whose addresses answers control the home through it, carrying only ciphertext", async () => {
    const carried: { from: "device" | "home"; bytes: Buffer }[] = [];
    const through = await relay(undefined, (from, bytes) => carried.push({ from, bytes }));
    const at = await home({ relayWaits: WAITS });
    at.pairing.relay.set(through.at);
    const grant = await at.join("view");
    await until(() => at.pairing.addresses().relay?.state === "ready");

    // At home, the welcome names the relay, which the device keeps beside its addresses.
    const atHome = await connectClient(grant, { changes: ["home-relay"] });
    expect(atHome.welcome.relay).toBe(through.at);
    await atHome.close();
    expect(carried).toEqual([]);

    // Away: none of its addresses answers, so the relay is the way in.
    const away = { ...grant, at: await nowhere(), relay: through.at };
    const device = await connectClient(away, { dial: { relay: null } });
    expect(device.welcome).toMatchObject({ t: "welcome", catchUp: "reload", access: "full" });
    const health = await device.invoke("inf:app:healthcheck", []);
    expect(health.capabilities).toEqual(["connection"]);
    // The captain's words cross as on the home's own network; the stand-in core refuses them.
    await expect(device.invoke("inf:converse", ["Merge the harbour fix"])).rejects.toThrow(
      "malformed request",
    );
    expect(at.asked.map(({ channel, actor }) => ({ channel, actor }))).toEqual([
      {
        channel: "inf:app:healthcheck",
        actor: { kind: "captain", view: grant.deviceId, viewVersion: PROTOCOL_VERSION },
      },
      {
        channel: "inf:converse",
        actor: { kind: "captain", view: grant.deviceId, viewVersion: PROTOCOL_VERSION },
      },
    ]);
    // Settings -> Devices says it came through the relay; where it dialed is still where it last did at home.
    const listed = at.pairing.list().find((entry) => entry.id === grant.deviceId);
    expect(listed?.throughRelay).toBe(true);
    await device.close();

    // What the relay copied is TLS records alone: a handshake first, then
    // application data, and not one byte of a frame, a path, a channel or a word.
    const fromDevice = Buffer.concat(
      carried.filter((c) => c.from === "device").map((c) => c.bytes),
    );
    const fromHome = Buffer.concat(carried.filter((c) => c.from === "home").map((c) => c.bytes));
    expect(fromDevice.length).toBeGreaterThan(0);
    expect(fromHome.length).toBeGreaterThan(0);
    expect(fromDevice[0]).toBe(0x16);
    expect(fromHome[0]).toBe(0x16);
    for (const plain of [
      "harbour",
      "healthcheck",
      "hello",
      "welcome",
      "inf:",
      CONNECTION_PATH,
      "Upgrade",
      grant.deviceId,
    ]) {
      expect(fromDevice.includes(plain)).toBe(false);
      expect(fromHome.includes(plain)).toBe(false);
    }
    // Neither certificate crosses in the clear either: TLS 1.3 encrypts both.
    const own = grant.cert.split("\n").slice(1, 3).join("");
    expect(fromDevice.includes(Buffer.from(own, "base64").subarray(0, 24))).toBe(false);
  });

  it("refuses a key the home does not hold, a computer that is not the home, and a link, as anywhere", async () => {
    const through = await relay();
    const at = await home({ relayWaits: WAITS });
    at.pairing.relay.set(through.at);
    const grant = await at.join("view");
    await until(() => at.pairing.addresses().relay?.state === "ready");
    const away = { ...grant, at: await nowhere(), relay: through.at };

    // A device whose key is not on the list reaches the home through the relay and is refused there.
    const stranger = createKeyIdentity("Stranger");
    const strangerSocket = await pinnedSocket({ relay: through.at }, grant.homeKey, stranger, {
      relay: null,
    });
    expect(await upgradeStatus(strangerSocket, grant.at)).toBe(401);

    // A link is used only where the home listens, never through the relay: the
    // request is not found there, and the link stays open for its own use.
    const { link } = at.pairing.invite({ kind: "view", at: at.at });
    await at.connection.settled();
    const linkSocket = await pinnedSocket(
      { relay: through.at },
      grant.homeKey,
      createKeyIdentity("Joiner"),
      { relay: null },
    );
    const status = await postStatus(linkSocket, grant.at, PAIR_PATH, {
      code: parsePairingLink(link).code,
      kind: "view",
      name: "Joiner",
    });
    expect(status).toBe(404);
    await expect(claimLink(link, { kind: "view", name: "Joiner" })).resolves.toMatchObject({
      kind: "view",
    });

    // Nor is a code for another computer's Firstmate heard through the relay,
    // even asked only whether it is open.
    const work = at.pairing.invite({ kind: "work", at: at.at });
    await at.connection.settled();
    const appSocket = await pinnedSocket(
      { relay: through.at },
      grant.homeKey,
      createKeyIdentity("Getter"),
      { relay: null },
    );
    expect(
      await postStatus(appSocket, grant.at, FETCH_APP_PATH, {
        code: parsePairingLink(work.link).code,
        check: true,
      }),
    ).toBe(FETCH_APP_REFUSAL_STATUS.unknown);

    // A relay that joins the device to another computer: the pin is checked
    // before a byte of a request, so the device refuses it, as at an address.
    const impostor = await anotherComputer();
    const crooked = await crookedRelay(impostor.port);
    await expect(dialHome({ ...away, relay: crooked }, { relay: null })).rejects.toBeInstanceOf(
      HomeKeyMismatchError,
    );
    expect(impostor.dialed()).toBe(1);
  });

  it("learns nothing of a device from a socket the relay joined", async () => {
    const through = await relay();
    const noticed: string[] = [];
    // What the reset farewells hear of each finished handshake, and nothing else changed.
    const at = await home({
      relayWaits: WAITS,
      wrap: (pairing) =>
        new Proxy(pairing, {
          get(target, name) {
            if (name === "noticed")
              return (socket: Socket) => noticed.push(socket.remoteAddress ?? "");
            const value = Reflect.get(target, name, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    });
    at.pairing.relay.set(through.at);
    const grant = await at.join("view");
    await until(() => at.pairing.addresses().relay?.state === "ready");
    const direct = noticed.length;
    expect(direct).toBeGreaterThan(0);

    const relayed = await pinnedSocket({ relay: through.at }, grant.homeKey, grant, {
      relay: null,
    });
    expect(await upgradeStatus(relayed, grant.at)).toBe(101);
    expect(noticed).toHaveLength(direct);
  });

  it("sends a computer that runs work its update through the relay when its address does not answer", async () => {
    let carried = 0;
    const through = await relay(undefined, () => {
      carried += 1;
    });
    const at = await home({ relayWaits: WAITS, app: () => bundle("the home's own copy") });
    at.pairing.relay.set(through.at);
    const user = await at.join("work", "Builder");
    await until(() => at.pairing.addresses().relay?.state === "ready");

    // An address that answers with another key is no reason to go round through the relay.
    const impostor = await anotherComputer();
    await expect(
      fetchFirstmate(
        { ...user, at: `127.0.0.1:${impostor.port}`, relay: through.at },
        new PassThrough(),
        { relay: null },
      ),
    ).rejects.toBeInstanceOf(HomeKeyMismatchError);
    expect(carried).toBe(0);

    const away = { ...user, at: await nowhere(), relay: through.at };

    const chunks: Buffer[] = [];
    const sink = new PassThrough();
    sink.on("data", (chunk: Buffer) => chunks.push(chunk));
    await fetchFirstmate(away, sink, { relay: null });
    expect(gunzipSync(Buffer.concat(chunks)).toString("latin1")).toContain("the home's own copy");
  });

  it("tells every connected device where the relay is when it changes", async () => {
    const through = await relay();
    const at = await home({ relayWaits: WAITS });
    const grant = await at.join("view");
    const device = await connectClient(grant, { changes: ["home-relay"] });
    expect(device.welcome.relay).toBeUndefined();

    at.pairing.relay.set(through.at);
    await until(() =>
      device.lives.some(
        (live) =>
          live.channel === HOME_ROUTES_LIVE &&
          (live.payload as { relay?: string }).relay === through.at,
      ),
    );
    at.pairing.relay.set(null);
    await until(() => {
      const last = device.lives.at(-1);
      return (
        last?.channel === HOME_ROUTES_LIVE &&
        (last.payload as { relay?: string }).relay === undefined
      );
    });
    await device.close();
  });
});

describe("a dial through the relay", () => {
  /** A relay that hears the dial, tells `heard`, and never answers it. */
  async function quietRelay(heard: () => void): Promise<string> {
    const held = new Set<Socket>();
    const server = createServer((socket) => {
      held.add(socket);
      socket.on("error", () => {});
      socket.once("data", heard);
    });
    const port = await claimedPort();
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    stops.push(
      () =>
        new Promise<void>((resolve) => {
          for (const socket of held) socket.destroy();
          server.close(() => resolve());
        }),
    );
    return `127.0.0.1:${port}`;
  }

  it("ends when its dial is stopped while the relay has not answered", async () => {
    const stopping = new AbortController();
    // The dial ends with the stop's own reason, never its wait running out.
    const stop = new Error("stopped");
    const at = await quietRelay(() => stopping.abort(stop));
    // The dial's own wait runs on a clock that never moves, so only the stop can end it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const dialed = pinnedSocket({ relay: at }, "pin", null, {
        relay: null,
        timeoutMs: 10_000,
        signal: stopping.signal,
      });
      await expect(dialed).rejects.toBe(stop);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives its TLS only the wait the relay's answer left", async () => {
    // The relay hears the dial, answers OK when the test says, then hears the TLS and never answers it.
    let relayed: Socket | null = null;
    let dialHeard: () => void = () => {};
    let tlsHeard: () => void = () => {};
    const heard = new Promise<void>((resolve) => (dialHeard = resolve));
    const tls = new Promise<void>((resolve) => (tlsHeard = resolve));
    const server = createServer((socket) => {
      relayed = socket;
      socket.on("error", () => {});
      socket.once("data", () => {
        dialHeard();
        socket.once("data", () => tlsHeard());
      });
    });
    const port = await claimedPort();
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    stops.push(
      () =>
        new Promise<void>((resolve) => {
          relayed?.destroy();
          server.close(() => resolve());
        }),
    );
    const at = `127.0.0.1:${port}`;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let ended: unknown = null;
      const dialed = pinnedSocket({ relay: at }, "pin", null, { relay: null, timeoutMs: 10_000 });
      dialed.catch((error) => (ended = error));
      await heard;
      // Nine of its ten seconds go waiting for the relay's answer.
      await vi.advanceTimersByTimeAsync(9_000);
      (relayed as Socket | null)?.write(relayLine({ said: "ok" }));
      await tls;
      await vi.advanceTimersByTimeAsync(999);
      expect(ended).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(ended).toBeInstanceOf(HomeDialTimeoutError);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the relay under the remote access policy (docs/relay.md)", () => {
  async function policyAt() {
    const source = scratchDir("relay-policy-");
    const file = join(source, "managed-policy.json");
    const policy = await createManagedPolicy({ standIns: { policyDir: source } });
    stops.push(() => policy.stop());
    const allow = async (kinds: readonly string[] | null) => {
      if (kinds === null) rmSync(file, { force: true });
      else writeFileSync(file, JSON.stringify({ allowRemoteAccess: kinds }));
      await policy.refresh();
    };
    return { policy, allow };
  }

  it("keeps no way out while the policy leaves nothing open over the network", async () => {
    const through = await relay();
    const { policy, allow } = await policyAt();
    await allow(["this-computer-users"]);
    const at = await home({ policy, relayWaits: WAITS, localDoor: scratchDir("relay-local-") });
    at.pairing.relay.set(through.at);
    const user = await at.join("work", "Builder");
    await at.connection.settled();
    expect(through.homes()).toEqual([]);

    await allow(["this-computer-users", "phones"]);
    await until(() => through.homes().length === 1);
    expect(through.homes()).toEqual([user.homeKey]);

    // Closing the network again lets the way out go.
    await allow(["this-computer-users"]);
    await until(() => through.homes().length === 0);
  });

  it("cuts what the relay joined, welcomed or not, once the policy closes the network", async () => {
    const through = await relay();
    const { policy, allow } = await policyAt();
    await allow(["this-computer-users", "phones"]);
    const at = await home({ policy, relayWaits: WAITS, localDoor: scratchDir("relay-local-") });
    at.pairing.relay.set(through.at);
    const grant = await at.join("view");
    await until(() => at.pairing.addresses().relay?.state === "ready");

    // A device that has finished its handshake through the relay and asked nothing yet.
    const relayed = await pinnedSocket({ relay: through.at }, grant.homeKey, grant, {
      relay: null,
    });
    const closed = new Promise<void>((resolve) => relayed.once("close", () => resolve()));
    await allow(["this-computer-users"]);
    await closed;
    expect(relayed.destroyed).toBe(true);
  });

  it("tells Settings at once when a computer's newest request came through the relay, and when it no longer does", async () => {
    const through = await relay();
    const at = await home({ relayWaits: WAITS });
    at.pairing.relay.set(through.at);
    const user = await at.join("work", "Builder");
    await until(() => at.pairing.addresses().relay?.state === "ready");
    const here = await connectClient(user, { as: "work" });
    await here.close();
    const listed = () => at.pairing.list().find((entry) => entry.id === user.deviceId);
    expect(listed()?.throughRelay).toBeFalsy();

    // Asking for Firstmate alone, with no connection after it, changes what the list says.
    const told: (boolean | undefined)[] = [];
    const off = at.pairing.subscribe(() => told.push(listed()?.throughRelay));
    const asking = await pinnedSocket({ relay: through.at }, user.homeKey, user, { relay: null });
    await postStatus(asking, user.at, FETCH_APP_PATH, {});
    expect(told.at(-1)).toBe(true);
    const toldThrough = told.length;

    // The same ask at its own address says so too, with nothing else to tell.
    const direct = await pinnedSocket({ address: user.at }, user.homeKey, user, { relay: null });
    await postStatus(direct, user.at, FETCH_APP_PATH, {});
    off();
    expect(told.length).toBeGreaterThan(toldThrough);
    expect(listed()).toBeDefined();
    expect(told.at(-1)).toBeFalsy();
  });

  it("counts a device that came through the relay as reached from another network", async () => {
    const through = await relay();
    const { policy, allow } = await policyAt();
    // Phones keep the network open; another user's work is admitted only on this computer.
    await allow(["this-computer-users", "phones"]);
    const at = await home({
      policy,
      relayWaits: WAITS,
      localDoor: scratchDir("relay-local-"),
      // Pairing reads the same policy, as the app wires it (homeDevices.ts).
      pairing: { remoteAllows: (kind) => remoteAllowed(policy.current().effective, kind) },
    });
    at.pairing.relay.set(through.at);
    const user = await at.join("work", "Builder");
    await until(() => at.pairing.addresses().relay?.state === "ready");

    // At its own address on this computer, its work gets in.
    const here = await connectClient(user, { as: "work" });
    await here.close();

    // The relay listens on loopback, yet what it joins comes from elsewhere:
    // the same work is held to work from other computers, which is left out,
    // and refused at admission, which the app and source downloads share.
    const relayed = await pinnedSocket({ relay: through.at }, user.homeKey, user, { relay: null });
    expect(await upgradeStatus(relayed, user.at)).toBe(401);
    // Nor does it get Firstmate there to update itself.
    const asking = await pinnedSocket({ relay: through.at }, user.homeKey, user, { relay: null });
    expect(await postStatus(asking, user.at, FETCH_APP_PATH, {})).toBe(
      FETCH_APP_REFUSAL_STATUS.unknown,
    );
  });
});

/** Another computer with a key of its own, at an address. */
async function anotherComputer(): Promise<{ port: number; dialed: () => number }> {
  const other = createKeyIdentity("Another computer");
  let dialed = 0;
  const server: TlsServer = createTlsServer(
    { key: other.key, cert: other.cert, minVersion: "TLSv1.3" },
    (socket) => socket.on("error", () => {}),
  );
  server.on("connection", () => {
    dialed += 1;
  });
  server.on("tlsClientError", () => {});
  const port = await claimedPort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  stops.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { port, dialed: () => dialed };
}

/** A relay that says yes to any device and joins it to the computer at `port`, whoever that is. */
async function crookedRelay(port: number): Promise<string> {
  const server: Server = createServer((device) => {
    device.on("error", () => {});
    void readLines(device, () => true).then(
      () => {
        device.write(relayLine({ said: "ok" }));
        const to = dialTcp(port, "127.0.0.1");
        to.on("error", () => device.destroy());
        device.pipe(to).pipe(device);
        device.resume();
      },
      () => device.destroy(),
    );
  });
  const listening = await claimedPort();
  await new Promise<void>((resolve) => server.listen(listening, "127.0.0.1", resolve));
  stops.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `127.0.0.1:${listening}`;
}
