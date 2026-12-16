import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createKeyIdentity } from "../devices/identity";
import { type RelayLink, startRelayLink } from "./relayLink";
import { RELAY_LINE_MAX, readRelayLine, relayLine } from "./relayWire";

/**
 * The home's side of the relay (docs/relay.md): after READY the relay
 * announces each device on its own line, and the home opens one connection
 * per announcement. A burst of announcements is read whole, and only an
 * unfinished line longer than the wire allows closes the link.
 */

const servers: Server[] = [];
const links: RelayLink[] = [];
afterEach(async () => {
  for (const link of links.splice(0)) link.close();
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
});

/** A stand-in relay that takes any proof, then writes `afterReady` on the control connection. */
async function fakeRelay(afterReady: string) {
  const accepts: string[] = [];
  let controlClosed = false;
  const server = createServer((socket: Socket) => {
    socket.setEncoding("latin1");
    let pending = "";
    socket.on("data", (text: string) => {
      pending += text;
      for (;;) {
        const end = pending.indexOf("\n");
        if (end < 0) return;
        const line = readRelayLine(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (line?.said === "home") socket.write(relayLine({ said: "challenge", nonce: "n0nce" }));
        if (line?.said === "proof") {
          socket.once("close", () => {
            controlClosed = true;
          });
          socket.write(`${relayLine({ said: "ready" })}${afterReady}`);
        }
        if (line?.said === "accept") accepts.push(line.id);
      }
    });
    socket.on("error", () => {});
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { at: `127.0.0.1:${address.port}`, accepts, closed: () => controlClosed };
}

function link(at: string, accept: (socket: Socket) => void) {
  const made = startRelayLink({
    at,
    identity: () => createKeyIdentity("home"),
    accept,
    retryMs: [60_000],
  });
  links.push(made);
  return made;
}

async function until(test: () => boolean, ms = 5_000) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("the home's link to its relay", () => {
  it("opens a connection for every device in a burst of announcements longer than 4 KiB", async () => {
    const ids = Array.from({ length: 80 }, (_, n) => `device-${n}-${"x".repeat(60)}`);
    const burst = ids.map((id) => relayLine({ said: "open", id })).join("");
    expect(burst.length).toBeGreaterThan(4096);
    const relay = await fakeRelay(burst);
    const handed: Socket[] = [];
    link(relay.at, (socket) => handed.push(socket));
    await until(() => relay.accepts.length === ids.length);
    expect(relay.accepts).toEqual(ids);
    expect(relay.closed()).toBe(false);
  });

  it("closes the link on a line longer than the wire allows, finished or not", async () => {
    for (const said of ["x".repeat(RELAY_LINE_MAX + 1), `${"x".repeat(RELAY_LINE_MAX + 1)}\n`]) {
      const relay = await fakeRelay(said);
      link(relay.at, () => {});
      await until(() => relay.closed());
      expect(relay.accepts).toEqual([]);
    }
  });
});
