import type { Server } from "node:https";
import type { Socket } from "node:net";
import type { PairedDevices } from "./connectionTypes";
import { type RelayLink, type RelayLinkOptions, startRelayLink } from "./relayLink";

/** A socket's two ends, as the relay's sockets are told apart from those dialed directly. */
type Ends = { localPort?: number; remoteAddress?: string; remotePort?: number };

export type RelayRoute = {
  /** Keeps the way out while `own` listens and a relay is set, and lets it go otherwise. */
  follow(): void;
  /** The relay a welcome and `inf:home:routes` tell devices, while a way out to it is kept. */
  at(): string | undefined;
  /** Whether the relay joined this socket, or the socket a request came on. */
  via(socket: Ends): boolean;
};

/**
 * The connection's side of the relay (docs/relay.md, "The computer's
 * side"): while devices are listened for and pairing names a relay, it keeps
 * this computer's way out there (`startRelayLink`), and hands each socket the
 * relay joins to `own()`, the TLS listener that shows this computer's own
 * key, exactly as a socket dialed directly reaches it. It remembers which
 * sockets came that way, so pairing never takes the relay's address for
 * where a device dialed, and tells pairing where the way out stands.
 * A change of relay tells every connected device (`routes`).
 */
export function relayRoute(options: {
  devices: PairedDevices;
  own: () => Server | null;
  routes: () => void;
  onProblem: (text: string) => void;
  waits?: Pick<RelayLinkOptions, "retryMs" | "lineMs" | "pingMs">;
}): RelayRoute {
  const { devices } = options;
  let kept: { key: string; at: string; link: RelayLink } | null = null;
  const relayed = new Set<string>();
  const endsOf = (socket: Ends) =>
    `${socket.localPort}|${socket.remoteAddress}|${socket.remotePort}`;
  const accept = (socket: Socket) => {
    const own = options.own();
    if (!own) {
      socket.destroy();
      return;
    }
    const ends = endsOf(socket);
    relayed.add(ends);
    socket.once("close", () => relayed.delete(ends));
    own.emit("connection", socket);
  };
  return {
    at: () => kept?.at,
    via: (socket) => relayed.size > 0 && relayed.has(endsOf(socket)),
    follow: () => {
      const at = options.own() ? (devices.relay?.at() ?? null) : null;
      // A new key proves itself again under its own pin.
      const key = at ? `${at}|${devices.identityTag?.() ?? ""}` : null;
      if ((kept?.key ?? null) === key) return;
      const was = kept?.at ?? null;
      kept?.link.close();
      kept = null;
      if (at && key) {
        try {
          const link: RelayLink = startRelayLink({
            at,
            identity: () => devices.identity(),
            accept,
            onState: (state) => {
              if (kept?.link === link) devices.relay?.heard(state);
            },
            ...options.waits,
          });
          kept = { key, at, link };
          devices.relay?.heard(link.state());
        } catch (error) {
          // i18n-exempt: a log line, never shown
          options.onProblem(`could not keep a way out to the relay: ${(error as Error).message}`);
        }
      }
      if (!kept && was !== null) devices.relay?.heard(null);
      if ((kept?.at ?? null) !== was) options.routes();
    },
  };
}
