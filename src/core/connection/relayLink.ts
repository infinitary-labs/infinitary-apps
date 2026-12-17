import { connect, type Socket } from "node:net";
import { splitDialAddress } from "@shared/devices";
import {
  homePinOf,
  proveHome,
  RELAY_LINE_MAX,
  RELAY_LINE_MS,
  RELAY_PING_MS,
  type RelayLine,
  type RelayRefusal,
  readLines,
  readRelayLine,
  relayLine,
} from "./relayWire";

/**
 * Where this computer's way out to its relay stands (docs/relay.md, "The
 * computer's side"): being made, ready for devices, out of reach, or refused
 * by the relay with its one word. Out of reach and refused both try again.
 */
export type RelayLinkState =
  | { state: "connecting" }
  | { state: "ready" }
  | { state: "unreachable" }
  | { state: "refused"; why: RelayRefusal };

export type RelayLinkOptions = {
  /** The relay, `host:port`. */
  at: string;
  /** This computer's own key and certificate, PEM, the ones its listener shows devices. */
  identity: () => { readonly key: string; readonly cert: string };
  /**
   * A device's socket the relay joined, before a byte of TLS: the
   * connection's own listener takes it from here, as one dialed directly.
   */
  accept: (socket: Socket) => void;
  onState?: (state: RelayLinkState) => void;
  /** The waits between tries, the last repeated; a refusal waits the last. */
  retryMs?: readonly number[];
  lineMs?: number;
  pingMs?: number;
};

export type RelayLink = {
  state(): RelayLinkState;
  close(): void;
};

/** One second, then longer, up to a minute between tries. */
export const RELAY_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000] as const;

/**
 * Keeps one outbound connection from this computer to its relay, so devices
 * reach it from any network with nothing opened on this computer: it dials
 * out, proves the key devices pin with a signature over the relay's fresh
 * challenge, and keeps that connection with a ping both ways. For each
 * device the relay announces, it opens one more connection to the relay and
 * hands it to `accept`, where the device's TLS meets this computer's own
 * listener, both keys and all. When the connection drops or the relay
 * refuses, it tries again on its own, longer each time.
 */
export function startRelayLink(options: RelayLinkOptions): RelayLink {
  const where = splitDialAddress(options.at);
  if (!where) throw new Error("The relay's address is not host:port.");
  const retry = options.retryMs ?? RELAY_RETRY_MS;
  const lineMs = options.lineMs ?? RELAY_LINE_MS;
  const pingMs = options.pingMs ?? RELAY_PING_MS;
  let current: RelayLinkState = { state: "connecting" };
  let closed = false;
  let failures = 0;
  let control: Socket | null = null;
  let timer: NodeJS.Timeout | null = null;
  const open = new Set<Socket>();

  const tell = (next: RelayLinkState) => {
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    current = next;
    try {
      options.onState?.(next);
    } catch {
      // A listener's failure leaves the link as it is.
    }
  };

  const later = (refused: boolean) => {
    if (closed) return;
    const step = refused
      ? (retry.at(-1) ?? 60_000)
      : (retry[Math.min(failures, retry.length - 1)] ?? 60_000);
    failures += 1;
    timer = setTimeout(() => {
      timer = null;
      void attempt();
    }, step);
    timer.unref?.();
  };

  const dialRelay = (): Socket => {
    const socket = connect({ host: where.host, port: where.port });
    socket.setNoDelay(true);
    socket.on("error", () => {});
    return socket;
  };

  /** One more connection for the device the relay names, handed on as it opens. */
  const acceptFor = (id: string) => {
    const socket = dialRelay();
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    socket.once("connect", () => {
      if (closed) {
        socket.destroy();
        return;
      }
      socket.write(relayLine({ said: "accept", id }));
      // It stays in `open` once handed on, so closing the link cuts it too.
      options.accept(socket);
    });
  };

  const attempt = async () => {
    if (closed) return;
    if (current.state !== "refused") tell({ state: "connecting" });
    const socket = dialRelay();
    control = socket;
    let refused: RelayRefusal | null = null;
    let after: Buffer = Buffer.alloc(0);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("error", reject);
        socket.once("close", () => reject(new Error("closed")));
      });
      const { key, cert } = options.identity();
      const home = homePinOf(cert);
      socket.write(relayLine({ said: "home", home }));
      let challenge: RelayLine | null = null;
      await readLines(
        socket,
        (text) => {
          challenge = readRelayLine(text);
          return true;
        },
        lineMs,
      );
      const asked = challenge as RelayLine | null;
      if (asked?.said === "no") refused = asked.why;
      if (asked?.said !== "challenge") throw new Error("The relay did not ask for a proof.");
      const proof = proveHome(key, cert, asked.nonce);
      socket.write(relayLine({ said: "proof", spki: proof.spki, signature: proof.signature }));
      let answer: RelayLine | null = null;
      after = await readLines(
        socket,
        (text) => {
          answer = readRelayLine(text);
          return true;
        },
        lineMs,
      );
      const said = answer as RelayLine | null;
      if (said?.said === "no") refused = said.why;
      if (said?.said !== "ready") throw new Error("The relay did not take this computer.");
      // Read in a promise step: a socket destroyed since never closes again, so it is tried anew.
      if (socket.destroyed) throw new Error("closed");
    } catch {
      socket.destroy();
      if (control === socket) control = null;
      if (closed) return;
      tell(refused ? { state: "refused", why: refused } : { state: "unreachable" });
      later(refused !== null);
      return;
    }
    if (closed) {
      socket.destroy();
      return;
    }
    failures = 0;
    tell({ state: "ready" });
    let heard = Date.now();
    // What came right after the relay's READY, such as a device it already
    // announced, is read first.
    let pending = after.toString("latin1");
    // Whole lines are read first, so a burst of announcements is never cut;
    // each line, finished or not, is held to the wire's length.
    const hear = () => {
      for (;;) {
        const end = pending.indexOf("\n");
        if (end < 0) break;
        if (end > RELAY_LINE_MAX) return void socket.destroy();
        const line = readRelayLine(pending.slice(0, end).replace(/\r$/, ""));
        pending = pending.slice(end + 1);
        if (line?.said === "open") acceptFor(line.id);
      }
      if (pending.length > RELAY_LINE_MAX) socket.destroy();
    };
    socket.setEncoding("latin1");
    socket.on("data", (text: string) => {
      heard = Date.now();
      pending += text;
      hear();
    });
    hear();
    const ping = setInterval(() => {
      if (Date.now() - heard > 2 * pingMs) socket.destroy();
      else socket.write(relayLine({ said: "ping" }));
    }, pingMs);
    ping.unref?.();
    socket.once("close", () => {
      clearInterval(ping);
      if (control === socket) control = null;
      if (closed) return;
      tell({ state: "unreachable" });
      later(false);
    });
    socket.resume();
  };

  void attempt();
  return {
    state: () => current,
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      control?.destroy();
      control = null;
      for (const socket of open) socket.destroy();
      open.clear();
    },
  };
}
