/**
 * The relay (docs/relay.md): a small program anyone runs on a server of
 * their own, so their devices reach their first mate's computer from any
 * network. The computer dials out to it and keeps that connection, proving
 * its own key; a device dials it naming that computer's pin; the relay asks
 * the computer for a fresh connection and joins the two sockets. From then
 * on it copies bytes both ways: the device's own TLS 1.3 with the computer,
 * both keys pinned, which the relay can neither read nor finish, since it
 * holds no key.
 *
 * Plain Node loads this file (`scripts/relay.ts`), so it imports nothing
 * through the project's aliases.
 */
import { randomBytes } from "node:crypto";
import { createServer, isIP, type Server, type Socket } from "node:net";
import {
  homeProven,
  RELAY_LINE_MAX,
  RELAY_LINE_MS,
  RELAY_PING_MS,
  type RelayLine,
  type RelayRefusal,
  readLines,
  readRelayLine,
  relayLine,
} from "./relayWire.ts";

export type RelayLimits = {
  /** Homes registered at once. */
  homes: number;
  /** Sockets open at once, from everywhere. */
  sockets: number;
  /**
   * Sockets open at once from one address, whatever they say: above what one
   * home opens, its connection and one for each joined device.
   */
  perAddress: number;
  /** Devices waiting at once for one home to answer. */
  waitingPerHome: number;
  /** Devices, waiting or joined, at once through one home: waiting ones hold a place too. */
  joinedPerHome: number;
  /**
   * Devices, waiting or joined, at once from one address through one home:
   * a home's pin is no secret, so one address cannot take every place it has.
   */
  perAddressPerHome: number;
};

export const RELAY_LIMITS: RelayLimits = {
  homes: 1_000,
  sockets: 8_192,
  perAddress: 96,
  waitingPerHome: 16,
  joinedPerHome: 64,
  perAddressPerHome: 8,
};

export type RelayOptions = {
  host?: string;
  /** 0 lets the system choose (tests). */
  port: number;
  /** Only these pins may register as a home; absent, any home that proves its key. */
  allow?: ReadonlySet<string>;
  limits?: Partial<RelayLimits>;
  /** How long a line, and a home's answer to a device, may take. */
  lineMs?: number;
  /** A home that says nothing for two of these is let go. */
  pingMs?: number;
  /** One line per event, naming no address and no byte of what was carried. */
  log?: (line: string) => void;
  /**
   * Sees every byte the relay copies between a device and its home, as it
   * copies it (tests prove with it that what passes is only ciphertext).
   */
  tap?: (from: "device" | "home", bytes: Buffer) => void;
};

export type Relay = {
  /** Where it listens, `host:port`. */
  readonly at: string;
  readonly port: number;
  /** The homes registered now, by pin. */
  homes(): string[];
  close(): Promise<void>;
};

type Waiting = {
  readonly home: string;
  readonly device: Socket;
  readonly rest: Buffer;
  readonly timer: NodeJS.Timeout;
};

/**
 * What a pin holds, shared by each connection its home registers with and
 * kept while a device it joined is still open, so a device that began under
 * an older connection, even one already gone, still counts for the newer.
 */
type Load = {
  joined: number;
  waiting: number;
  /** Devices waiting or joined, by the address each dialed from. */
  readonly from: Map<string, number>;
};

type Home = {
  readonly pin: string;
  readonly control: Socket;
  readonly load: Load;
  lastHeard: number;
};

/**
 * What the per-address limits count a peer by: an IPv4 address as it is,
 * and an IPv6 one by its /64, since one host commonly holds a whole /64 and
 * could otherwise take every place with addresses of its own.
 */
export function relayAddressKey(address: string): string {
  const bare = address.replace(/%.*$/, "");
  // Anything that is not an IPv6 address, IPv4 included, is counted as written.
  if (isIP(bare) !== 6) return bare;
  // A dotted IPv4 tail is two of the eight groups.
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(bare);
  const [a = 0, b = 0, c = 0, d = 0] = dotted ? dotted.slice(1).map(Number) : [];
  const hex = dotted
    ? `${bare.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
    : bare;
  const [head = "", tail] = hex.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const words = (
    tail === undefined
      ? front
      : [...front, ...Array(8 - front.length - back.length).fill("0"), ...back]
  ).map((group) => Number.parseInt(group || "0", 16));
  // An IPv4-mapped address, however it is written, is the IPv4 address it maps.
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
    const [high = 0, low = 0] = words.slice(6);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return `${words
    .slice(0, 4)
    .map((word) => word.toString(16))
    .join(":")}::/64`;
}

/**
 * Starts a relay. It never terminates TLS, never sees a key and keeps
 * nothing on disk: what it knows is which pins are registered now, and for
 * each joined connection when it began and how many bytes went each way.
 */
export async function startRelay(options: RelayOptions): Promise<Relay> {
  const limits = { ...RELAY_LIMITS, ...options.limits };
  const lineMs = options.lineMs ?? RELAY_LINE_MS;
  const pingMs = options.pingMs ?? RELAY_PING_MS;
  const log = options.log ?? ((line: string) => console.info(`[relay] ${line}`));
  const homes = new Map<string, Home>();
  const loads = new Map<string, Load>();
  const waiting = new Map<string, Waiting>();
  const perAddress = new Map<string, number>();
  const sockets = new Set<Socket>();
  const short = (pin: string) => pin.slice(0, 8);
  // A pin's load goes once no home holds it and no device it took is open.
  const settle = (pin: string, load: Load) => {
    if (homes.has(pin) || load.joined > 0 || load.waiting > 0) return;
    if (loads.get(pin) === load) loads.delete(pin);
  };

  // The refusal is written and the socket half-closed; one that does not
  // close its own side soon is let go.
  const refuse = (socket: Socket, why: RelayRefusal) => {
    socket.end(relayLine({ said: "no", why }));
    setTimeout(() => socket.destroy(), lineMs).unref();
  };
  // Past a socket limit nothing is kept waiting: the refusal goes and the
  // socket with it, so sockets past the limit hold no place and no timer.
  const refuseAtOnce = (socket: Socket) => {
    socket.end(relayLine({ said: "no", why: "busy" }), () => socket.destroy());
  };

  const join = (wait: Waiting, home: Home, homeSocket: Socket, homeRest: Buffer) => {
    const { device } = wait;
    home.load.joined += 1;
    const began = Date.now();
    let fromDevice = 0;
    let fromHome = 0;
    const tap = options.tap;
    device.write(relayLine({ said: "ok" }));
    if (homeRest.length > 0) device.write(homeRest);
    if (wait.rest.length > 0) homeSocket.write(wait.rest);
    fromDevice += wait.rest.length;
    fromHome += homeRest.length;
    device.on("data", (bytes: Buffer) => {
      fromDevice += bytes.length;
      tap?.("device", bytes);
    });
    homeSocket.on("data", (bytes: Buffer) => {
      fromHome += bytes.length;
      tap?.("home", bytes);
    });
    device.pipe(homeSocket);
    homeSocket.pipe(device);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      home.load.joined -= 1;
      settle(home.pin, home.load);
      device.destroy();
      homeSocket.destroy();
      log(
        // i18n-exempt: a log line on the relay's own server, never shown in the app
        `home ${short(home.pin)}: a connection ended after ${Math.round((Date.now() - began) / 1000)} s, ${fromDevice} bytes from the device, ${fromHome} from the home`,
      );
    };
    device.once("close", end);
    homeSocket.once("close", end);
    device.on("error", end);
    homeSocket.on("error", end);
    device.resume();
    homeSocket.resume();
  };

  // Each socket below was read in a promise step, so it may have been
  // destroyed since; its close then already ran, and a listener added now never would.
  const asDevice = (socket: Socket, pin: string, rest: Buffer) => {
    if (socket.destroyed) return;
    const home = homes.get(pin);
    if (!home) return refuse(socket, "away");
    const { load } = home;
    const address = relayAddressKey(socket.remoteAddress ?? "");
    if (
      load.waiting >= limits.waitingPerHome ||
      load.waiting + load.joined >= limits.joinedPerHome ||
      (load.from.get(address) ?? 0) >= limits.perAddressPerHome
    )
      return refuse(socket, "busy");
    load.from.set(address, (load.from.get(address) ?? 0) + 1);
    socket.once("close", () => {
      const left = (load.from.get(address) ?? 1) - 1;
      if (left > 0) load.from.set(address, left);
      else load.from.delete(address);
    });
    const id = randomBytes(16).toString("base64url");
    load.waiting += 1;
    const timer = setTimeout(() => {
      if (!waiting.delete(id)) return;
      load.waiting -= 1;
      refuse(socket, "late");
    }, lineMs);
    waiting.set(id, { home: pin, device: socket, rest, timer });
    socket.once("close", () => {
      const wait = waiting.get(id);
      if (wait?.device !== socket) return;
      waiting.delete(id);
      clearTimeout(timer);
      load.waiting -= 1;
    });
    home.control.write(relayLine({ said: "open", id }));
  };

  const asAccept = (socket: Socket, id: string, rest: Buffer) => {
    if (socket.destroyed) return;
    const wait = waiting.get(id);
    const home = wait ? homes.get(wait.home) : undefined;
    if (!wait || !home) {
      socket.destroy();
      return;
    }
    waiting.delete(id);
    clearTimeout(wait.timer);
    home.load.waiting -= 1;
    join(wait, home, socket, rest);
  };

  const asHome = async (socket: Socket, pin: string) => {
    if (options.allow && !options.allow.has(pin)) return refuse(socket, "not-allowed");
    if (!homes.has(pin) && homes.size >= limits.homes) return refuse(socket, "busy");
    const nonce = randomBytes(32).toString("base64url");
    socket.write(relayLine({ said: "challenge", nonce }));
    let proof: Extract<RelayLine, { said: "proof" }> | null = null;
    let after: Buffer;
    try {
      after = await readLines(
        socket,
        (text) => {
          const line = readRelayLine(text);
          if (line?.said !== "proof") throw new Error("Not a proof.");
          proof = line;
          return true;
        },
        lineMs,
      );
    } catch {
      return refuse(socket, "malformed");
    }
    if (socket.destroyed) return;
    if (!proof || !homeProven(pin, nonce, proof)) return refuse(socket, "unproven");
    // Other homes may have proven themselves while this one was proving.
    if (!homes.has(pin) && homes.size >= limits.homes) return refuse(socket, "busy");
    // A home that proves its key again takes its place from a connection
    // that may be gone without saying so, as after its network moved.
    const before = homes.get(pin);
    if (before) before.control.destroy();
    const home: Home = {
      pin,
      control: socket,
      load: loads.get(pin) ?? { joined: 0, waiting: 0, from: new Map() },
      lastHeard: Date.now(),
    };
    homes.set(pin, home);
    loads.set(pin, home.load);
    socket.write(relayLine({ said: "ready" }));
    // i18n-exempt: a log line on the relay's own server, never shown in the app
    log(`home ${short(pin)} is here`);
    // Devices the older connection was asked for and never answered are
    // asked of this one, each within the wait it already has.
    for (const [id, wait] of waiting)
      if (wait.home === pin) socket.write(relayLine({ said: "open", id }));
    let pending = "";
    const heard = (text: string) => {
      home.lastHeard = Date.now();
      pending += text;
      for (;;) {
        const end = pending.indexOf("\n");
        if (end < 0) break;
        if (end > RELAY_LINE_MAX) return void socket.destroy();
        const line = readRelayLine(pending.slice(0, end).replace(/\r$/, ""));
        pending = pending.slice(end + 1);
        if (line?.said === "ping") socket.write(relayLine({ said: "pong" }));
      }
      if (pending.length > RELAY_LINE_MAX) socket.destroy();
    };
    socket.setEncoding("latin1");
    socket.on("data", heard);
    // What came with the proof is heard as if it came after it.
    if (after.length > 0) heard(after.toString("latin1"));
    const quiet = setInterval(() => {
      if (Date.now() - home.lastHeard > 2 * pingMs) socket.destroy();
    }, pingMs);
    quiet.unref();
    socket.once("close", () => {
      clearInterval(quiet);
      if (homes.get(pin) !== home) return;
      homes.delete(pin);
      // i18n-exempt: a log line on the relay's own server, never shown in the app
      log(`home ${short(pin)} went`);
      for (const [id, wait] of waiting) {
        if (wait.home !== pin) continue;
        waiting.delete(id);
        clearTimeout(wait.timer);
        home.load.waiting -= 1;
        refuse(wait.device, "away");
      }
      settle(pin, home.load);
    });
    socket.resume();
  };

  const server: Server = createServer({ pauseOnConnect: true }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);
    const address = relayAddressKey(socket.remoteAddress ?? "");
    const open = (perAddress.get(address) ?? 0) + 1;
    perAddress.set(address, open);
    socket.once("close", () => {
      const left = (perAddress.get(address) ?? 1) - 1;
      if (left > 0) perAddress.set(address, left);
      else perAddress.delete(address);
    });
    if (open > limits.perAddress || sockets.size > limits.sockets) return refuseAtOnce(socket);
    let first: RelayLine | null = null;
    readLines(
      socket,
      (text) => {
        first = readRelayLine(text);
        return true;
      },
      lineMs,
    ).then(
      (rest) => {
        const line = first as RelayLine | null;
        if (line?.said === "dial") return asDevice(socket, line.home, rest);
        if (line?.said === "accept") return asAccept(socket, line.id, rest);
        if (line?.said === "home" && rest.length === 0) return void asHome(socket, line.home);
        refuse(socket, "malformed");
      },
      () => socket.destroy(),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: options.host ?? "0.0.0.0", port: options.port }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const where = server.address();
  const port = where && typeof where === "object" ? where.port : options.port;
  const host = options.host ?? "0.0.0.0";
  return {
    at: `${host.includes(":") ? `[${host}]` : host}:${port}`,
    port,
    homes: () => [...homes.keys()],
    close: () =>
      new Promise<void>((resolve) => {
        for (const wait of waiting.values()) clearTimeout(wait.timer);
        waiting.clear();
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
