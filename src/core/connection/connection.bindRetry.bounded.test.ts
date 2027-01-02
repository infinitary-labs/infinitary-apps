import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { Server as NetServer } from "node:net";
import { Duplex } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { standInCore } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { startConnection } from "./connection";
import type { PairedDevices } from "./connectionTypes";

// Issue 1357. Rule, in any order of events: while something is paired and
// remote access is allowed, the connection listens on every wanted address
// that was free at a try since, never closes one it still wants under the same
// key, and has one try pending exactly while an address is missing; otherwise
// it listens on none and has no try pending. One event tries an address once.
// A window that came in at the browser door loses its connection only when one
// of these listeners closes or remote access is refused, never to a try alone.
// Bounded check: every order of three events from each start below, with and
// without the local door. The bind, pairing, the policy and the timers are stood
// in. A window is a bare socket that sends no hello and ends on a close frame,
// so this checks which connections are closed, not a live browser session.
const LOOPBACK = "127.0.0.1";
const WIFI = "192.168.1.20";
const PORT = 47_623;
const LONGEST_WAIT_MS = 30_000;
/** The first byte of a WebSocket close frame. */
const WS_CLOSE = 0x88;
const EVENTS = [
  "loopback",
  "wifi",
  "pairing",
  "policy",
  "policy off and on",
  "policy off and on during the next bind",
  "key",
  "wait",
  "wake",
] as const;
type Event = (typeof EVENTS)[number];

const system = vi.hoisted(() => ({
  busy: new Set<string>(),
  open: new Map<string, NetServer>(),
  tries: new Map<string, number>(),
  duringBind: null as (() => void) | null,
}));
vi.mock("./addresses", async (original) => ({
  ...(await original<typeof import("./addresses")>()),
  listenOn: (hosts: readonly string[]) => [...hosts],
}));
vi.mock("./deviceListener", () => ({
  bindConnectionListener: async ({
    host,
    at,
    devices,
    remoteServers,
  }: {
    host: string;
    at: number;
    devices?: PairedDevices;
    remoteServers?: Set<NetServer>;
  }) => {
    if (devices) {
      system.tries.set(host, (system.tries.get(host) ?? 0) + 1);
      const during = system.duringBind;
      system.duringBind = null;
      during?.();
    }
    if (devices && (system.busy.has(host) || system.open.has(host)))
      throw new Error(`listen EADDRINUSE: address already in use ${host}:${at}`);
    const server = Object.assign(new EventEmitter(), {
      listening: true,
      close: () => {
        server.listening = false;
        if (system.open.get(host) === made) system.open.delete(host);
        remoteServers?.delete(made);
      },
    });
    const made = server as unknown as NetServer;
    if (devices) system.open.set(host, made);
    remoteServers?.add(made);
    return { server: made, port: at };
  },
}));

/** Events that try nothing by themselves. */
const QUIET: ReadonlySet<string> = new Set([
  "loopback",
  "wifi",
  "policy off and on during the next bind",
]);

/** A policy that flips during a bind queues more work behind the work awaited. */
async function settles(connection: ReturnType<typeof startConnection>) {
  await connection.settled();
  await connection.settled();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function home(busy: readonly string[], localDoor?: string) {
  system.busy = new Set(busy);
  system.open.clear();
  system.tries.clear();
  system.duringBind = null;
  let paired = true;
  let allowed = true;
  let key = 0;
  let flips = 0;
  const told = { pairing: () => {}, policy: () => {} };
  const problems: string[] = [];
  const devices: PairedDevices = {
    any: () => paired,
    subscribe: (listener) => {
      told.pairing = listener;
      return () => {};
    },
    identity: () => ({ key: "", cert: "" }),
    identityTag: () => String(key),
    admit: () => null,
    holds: () => false,
    controls: () => false,
    takesWork: () => false,
    claim: () => {
      throw new Error("Nothing joins here.");
    },
    leave: () => {},
    systemOf: () => undefined,
  };
  const policy = {
    current: () => ({ effective: { disableRemoteAccess: !allowed } }),
    subscribe: (listener: () => void) => {
      told.policy = listener;
      return () => {};
    },
  } as unknown as Pick<ManagedPolicyOwner, "current" | "subscribe">;
  const connection = startConnection({
    ...standInCore(),
    devices,
    policy,
    port: PORT,
    address: () => [LOOPBACK, WIFI],
    beatEvery: () => () => {},
    browsers: {
      any: () => true,
      holds: () => true,
      remove: () => false,
      subscribe: () => () => {},
    },
    onProblem: (text) => problems.push(text),
    ...(localDoor ? { localDoor } : {}),
  });
  const policyOffAndOn = () => {
    const was = allowed;
    allowed = false;
    told.policy();
    allowed = was;
    told.policy();
    flips += 1;
  };
  const toggleBusy = (address: string) => {
    if (!system.busy.delete(address)) system.busy.add(address);
  };
  const happens: Record<Event, () => unknown> = {
    loopback: () => toggleBusy(LOOPBACK),
    wifi: () => toggleBusy(WIFI),
    pairing: () => {
      paired = !paired;
      told.pairing();
    },
    policy: () => {
      allowed = !allowed;
      told.policy();
    },
    "policy off and on": policyOffAndOn,
    "policy off and on during the next bind": () => {
      system.duringBind = policyOffAndOn;
    },
    key: () => {
      key += 1;
      told.pairing();
    },
    wait: () => vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS),
    wake: () => connection.listenAgain(),
  };
  return { connection, problems, happens, on: () => paired && allowed, flips: () => flips };
}

function browserWindow(connection: ReturnType<typeof startConnection>) {
  const socket: Duplex = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      done();
      if (chunk[0] === WS_CLOSE) socket.destroy();
    },
  });
  const request = {
    method: "GET",
    headers: {
      upgrade: "websocket",
      "sec-websocket-key": Buffer.alloc(16).toString("base64"),
      "sec-websocket-version": "13",
    },
    socket,
  } as unknown as IncomingMessage;
  if (!connection.acceptBrowser?.(request, socket, Buffer.alloc(0), "browser")) return null;
  return {
    connected: () => !socket.destroyed,
    gone: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

async function follows(start: readonly string[], events: readonly Event[], localDoor?: string) {
  const { connection, problems, happens, on: isOn, flips } = home(start, localDoor);
  let window: ReturnType<typeof browserWindow> = null;
  let windowsKept = 0;
  let expected = new Set<string>();
  const check = async (
    event: Event | "start",
    before: ReadonlyMap<string, NetServer>,
    flipped: boolean,
  ) => {
    const on = isOn();
    const reopened = event === "key" || flipped;
    if (!on) expected = new Set();
    else if (!QUIET.has(event)) {
      if (reopened) expected = new Set();
      for (const address of [LOOPBACK, WIFI]) if (!system.busy.has(address)) expected.add(address);
    }
    const wanted = [LOOPBACK, WIFI].filter((address) => expected.has(address));
    const where = `${start.join("+") || "all free"} > ${events.join(" > ")}, at ${event}`;
    expect(connection.listening(), where).toEqual(wanted.map((address) => `${address}:${PORT}`));
    expect([...system.open.keys()].sort(), where).toEqual([...wanted].sort());
    if (!reopened)
      for (const [address, server] of before)
        if (expected.has(address)) expect(system.open.get(address), where).toBe(server);
    expect(vi.getTimerCount(), where).toBe(on && wanted.length < 2 ? 1 : 0);
    if (event !== "wait" && !flipped)
      expect(Math.max(0, ...system.tries.values()), where).toBeLessThanOrEqual(1);
  };
  await settles(connection);
  await check("start", new Map(), false);
  for (const event of events) {
    const before = new Map(system.open);
    const flipsBefore = flips();
    if (!window?.connected()) window = isOn() ? browserWindow(connection) : null;
    system.tries.clear();
    await happens[event]();
    await settles(connection);
    const flipped = flips() > flipsBefore;
    const listenerClosed = [...before.values()].some((server) => !server.listening);
    if (window && event !== "policy" && !flipped && !listenerClosed) {
      windowsKept += 1;
      expect(window.connected(), `${events.join(" > ")}, window at ${event}`).toBe(true);
    }
    if (window && !window.connected()) await window.gone();
    await check(event, before, flipped);
  }
  await connection.close();
  expect(system.open.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  return { problems, windowsKept };
}

const STARTS = [[[]], [[LOOPBACK]], [[WIFI]], [[LOOPBACK, WIFI]]];
const ORDERS = EVENTS.flatMap((first) =>
  EVENTS.flatMap((second) => EVENTS.map((third): Event[] => [first, second, third])),
);

describe.each([
  ["with", true],
  ["without", false],
] as const)("every order of three events, %s the local door", (_, door) => {
  it.each(STARTS)(
    "listens on every free address and cuts no window, busy at start: %j",
    async (start) => {
      const localDoor = door ? scratchDir("bind-retry-local-") : undefined;
      let orders = 0;
      let windowsKept = 0;
      for (const events of ORDERS) {
        windowsKept += (await follows(start, events, localDoor)).windowsKept;
        orders += 1;
      }
      expect(orders).toBe(9 ** 3);
      expect(windowsKept).toBeGreaterThan(0);
    },
  );
});

it("says a repeated failure once, and says it again after it recovered", async () => {
  const wifiBusy = `could not listen: listen EADDRINUSE: address already in use ${WIFI}:${PORT}`;
  expect((await follows([WIFI], ["wait", "wait", "wait"])).problems).toEqual([wifiBusy]);
  expect((await follows([WIFI], ["wifi", "wait", "wifi", "key"])).problems).toEqual([
    wifiBusy,
    wifiBusy,
  ]);
});

it("tries again after 1, 2, 4, 8 and 15 seconds, then every 30, and from 1 again once woken", async () => {
  const { connection } = home([LOOPBACK, WIFI]);
  await settles(connection);
  let tries = 1;
  const triesAfter = async (seconds: number) => {
    await vi.advanceTimersByTimeAsync(seconds * 1_000 - 1);
    await settles(connection);
    expect(system.tries.get(WIFI), `just before ${seconds} s`).toBe(tries);
    await vi.advanceTimersByTimeAsync(1);
    await settles(connection);
    tries += 1;
    expect(system.tries.get(WIFI), `after ${seconds} s`).toBe(tries);
  };
  for (const seconds of [1, 2, 4, 8, 15, 30, 30]) await triesAfter(seconds);
  connection.listenAgain();
  await settles(connection);
  tries += 1;
  expect(system.tries.get(WIFI)).toBe(tries);
  await triesAfter(1);
  await triesAfter(2);
  await connection.close();
});
