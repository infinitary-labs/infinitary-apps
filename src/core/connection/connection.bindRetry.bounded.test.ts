import { EventEmitter } from "node:events";
import type { Server as NetServer } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { standInCore } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { startConnection } from "./connection";
import type { PairedDevices } from "./connectionTypes";

// Issue 1357. Rule, in any order of events: while something is paired and
// remote access is allowed, the connection listens on every wanted address
// that was free at a try since, never closes one it still wants under the same
// key, and has one try pending exactly while an address is missing; otherwise
// it listens on none and has no try pending.
// Bounded check: every order of three events from each start below, with and
// without the local door. Only the system's own bind is stood in.
const LOOPBACK = "127.0.0.1";
const WIFI = "192.168.1.20";
const PORT = 47_623;
const LONGEST_WAIT_MS = 30_000;
const EVENTS = ["loopback", "wifi", "pairing", "policy", "key", "wait", "wake"] as const;
type Event = (typeof EVENTS)[number];

const system = vi.hoisted(() => ({
  busy: new Set<string>(),
  open: new Map<string, NetServer>(),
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
    if (devices && (system.busy.has(host) || system.open.has(host)))
      throw new Error(`listen EADDRINUSE: address already in use ${host}:${at}`);
    const server = Object.assign(new EventEmitter(), {
      close: () => {
        if (system.open.get(host) === server) system.open.delete(host);
        remoteServers?.delete(server);
      },
    }) as unknown as NetServer;
    if (devices) system.open.set(host, server);
    remoteServers?.add(server);
    return { server, port: at };
  },
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function follows(start: readonly string[], events: readonly Event[], localDoor?: string) {
  system.busy = new Set(start);
  system.open.clear();
  let paired = true;
  let allowed = true;
  let key = 0;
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
    onProblem: (text) => problems.push(text),
    ...(localDoor ? { localDoor } : {}),
  });

  let expected = new Set<string>();
  const check = async (event: Event | "start", before: ReadonlyMap<string, NetServer>) => {
    await connection.settled();
    const on = paired && allowed;
    if (!on) expected = new Set();
    else if (event !== "loopback" && event !== "wifi") {
      if (event === "key") expected = new Set();
      for (const address of [LOOPBACK, WIFI]) if (!system.busy.has(address)) expected.add(address);
    }
    const wanted = [LOOPBACK, WIFI].filter((address) => expected.has(address));
    const where = `${start.join("+") || "all free"} > ${events.join(" > ")}, at ${event}`;
    expect(connection.listening(), where).toEqual(wanted.map((address) => `${address}:${PORT}`));
    expect([...system.open.keys()].sort(), where).toEqual([...wanted].sort());
    if (event !== "key")
      for (const [address, server] of before)
        if (expected.has(address)) expect(system.open.get(address), where).toBe(server);
    expect(vi.getTimerCount(), where).toBe(on && wanted.length < 2 ? 1 : 0);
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
    key: () => {
      key += 1;
      told.pairing();
    },
    wait: () => vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS),
    wake: () => connection.listenAgain(),
  };
  await check("start", new Map());
  for (const event of events) {
    const before = new Map(system.open);
    await happens[event]();
    await check(event, before);
  }
  await connection.close();
  expect(system.open.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  return problems;
}

const STARTS = [[], [LOOPBACK], [WIFI], [LOOPBACK, WIFI]];
const ORDERS = EVENTS.flatMap((first) =>
  EVENTS.flatMap((second) => EVENTS.map((third): Event[] => [first, second, third])),
);

it.each([
  ["with", true],
  ["without", false],
] as const)(
  "listens on every free address in every order of three events, %s the local door",
  async (_, door) => {
    const localDoor = door ? scratchDir("bind-retry-local-") : undefined;
    let orders = 0;
    for (const start of STARTS)
      for (const events of ORDERS) {
        await follows(start, events, localDoor);
        orders += 1;
      }
    expect(orders).toBe(4 * 7 ** 3);
  },
);

it("says a repeated failure once, and says it again after it recovered", async () => {
  const wifiBusy = `could not listen: listen EADDRINUSE: address already in use ${WIFI}:${PORT}`;
  expect(await follows([WIFI], ["wait", "wait", "wait"])).toEqual([wifiBusy]);
  expect(await follows([WIFI], ["wifi", "wait", "wifi", "key"])).toEqual([wifiBusy, wifiBusy]);
});
