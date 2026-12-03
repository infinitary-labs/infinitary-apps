import { constants as cryptoConstants } from "node:crypto";
import type { Server } from "node:https";
import { Server as NetServer, type Socket } from "node:net";

/**
 * The connection's TLS listeners (docs/connection.md, "When and where it
 * listens"): TLS 1.3 only, with the key it is given - the home's own for
 * devices, the door's own for the local door - on every address including
 * loopback: a device checks the key before it sends anything, and shows its
 * own, which pairing reads. No session is resumed, so every connection
 * shows both keys again.
 */
export const tlsWith = (identity: { key: string; cert: string }) => ({
  key: identity.key,
  cert: identity.cert,
  requestCert: true,
  rejectUnauthorized: false,
  secureOptions: cryptoConstants.SSL_OP_NO_TICKET,
  minVersion: "TLSv1.3" as const,
  handshakeTimeout: 10_000,
  headersTimeout: 10_000,
  requestTimeout: 10_000,
  // Node looks for connections past those limits this often: 30 s unless told.
  connectionsCheckingInterval: 1_000,
});

/**
 * The listener that picks which key a connection is shown and hands it to the
 * TLS listener showing that key (`identityFor`); those never listen
 * themselves, so closing it closes them too.
 */
export class KeyFront extends NetServer {
  constructor(
    private readonly shownBy: ReadonlyMap<string, Server>,
    handOn: (socket: Socket) => void,
  ) {
    super(handOn);
  }

  override close(callback?: (error?: Error) => void): this {
    for (const listener of this.shownBy.values()) listener.close();
    return super.close(callback);
  }
}
