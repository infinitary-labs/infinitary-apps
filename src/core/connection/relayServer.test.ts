import { connect, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createKeyIdentity } from "../devices/identity";
import { type Relay, startRelay } from "./relayServer";
import {
  homePinOf,
  proveHome,
  type RelayLine,
  readLines,
  readRelayLine,
  relayLine,
} from "./relayWire";

/**
 * The relay on its own (docs/relay.md): a computer registers only by proving
 * the key its pin names, a device naming that pin is joined to a connection
 * the computer opens for it, and from then on the relay copies bytes it does
 * not read. Each refusal is one word on a line, and the limits hold.
 */

const open: Relay[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(open.splice(0).map((relay) => relay.close()));
});

async function relay(options: Partial<Parameters<typeof startRelay>[0]> = {}) {
  const made = await startRelay({ host: "127.0.0.1", port: 0, log: () => {}, ...options });
  open.push(made);
  return made;
}

/** Each dialed socket's close, heard from its start: a socket that is not read still closes. */
const closings = new WeakMap<Socket, Promise<void>>();

function dial(relay: Relay): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port: relay.port }, () => resolve(socket));
    closings.set(socket, new Promise((closed) => socket.once("close", () => closed())));
    socket.once("error", reject);
    sockets.push(socket);
  });
}

async function line(socket: Socket): Promise<{ line: RelayLine | null; rest: Buffer }> {
  let read: RelayLine | null = null;
  const rest = await readLines(socket, (text) => {
    read = readRelayLine(text);
    return true;
  });
  return { line: read, rest };
}

/** A computer that registers with `identity` under `pin`, answering the challenge with `prove`. */
async function home(
  at: Relay,
  identity = createKeyIdentity("home"),
  pin = homePinOf(identity.cert),
  prove = identity,
) {
  const control = await dial(at);
  control.write(relayLine({ said: "home", home: pin }));
  const asked = await line(control);
  if (asked.line?.said !== "challenge") return { control, answer: asked.line, identity, pin };
  const proof = proveHome(prove.key, prove.cert, asked.line.nonce);
  control.write(relayLine({ said: "proof", spki: proof.spki, signature: proof.signature }));
  const answer = await line(control);
  return { control, answer: answer.line, identity, pin };
}

describe("the relay", () => {
  it("registers a computer that proves its key, and refuses one that shows another key for that pin", async () => {
    const at = await relay();
    const own = await home(at);
    expect(own.answer).toEqual({ said: "ready" });
    expect(at.homes()).toEqual([own.pin]);

    // An impostor names the real computer's pin but holds only its own key.
    const impostor = await home(at, createKeyIdentity("impostor"), own.pin);
    expect(impostor.answer).toEqual({ said: "no", why: "unproven" });
    expect(at.homes()).toEqual([own.pin]);
  });

  it("lets only the computers its person allows register, when they name any", async () => {
    const allowed = createKeyIdentity("allowed");
    const at = await relay({ allow: new Set([homePinOf(allowed.cert)]) });
    expect((await home(at, allowed)).answer).toEqual({ said: "ready" });
    expect((await home(at)).answer).toEqual({ said: "no", why: "not-allowed" });
  });

  it("joins a device to a connection its computer opens, and copies bytes both ways unread", async () => {
    const seen: { from: string; bytes: string }[] = [];
    const at = await relay({ tap: (from, bytes) => seen.push({ from, bytes: bytes.toString() }) });
    const own = await home(at);

    const device = await dial(at);
    device.write(relayLine({ said: "dial", home: own.pin }));
    const opened = await line(own.control);
    expect(opened.line?.said).toBe("open");
    const id = opened.line?.said === "open" ? opened.line.id : "";

    const homeSide = await dial(at);
    homeSide.write(relayLine({ said: "accept", id }));
    expect((await line(device)).line).toEqual({ said: "ok" });

    device.write("from the device");
    homeSide.resume();
    const atHome = await new Promise<string>((resolve) =>
      homeSide.once("data", (bytes: Buffer) => resolve(bytes.toString())),
    );
    expect(atHome).toBe("from the device");
    homeSide.write("from the home");
    device.resume();
    const atDevice = await new Promise<string>((resolve) =>
      device.once("data", (bytes: Buffer) => resolve(bytes.toString())),
    );
    expect(atDevice).toBe("from the home");
    expect(seen).toEqual([
      { from: "device", bytes: "from the device" },
      { from: "home", bytes: "from the home" },
    ]);
  });

  it("says a computer that is not there is away, and one that does not answer in time is late", async () => {
    const at = await relay({ lineMs: 200 });
    const device = await dial(at);
    device.write(relayLine({ said: "dial", home: "A".repeat(43) }));
    expect((await line(device)).line).toEqual({ said: "no", why: "away" });

    // A computer that never opens the connection the relay asked for.
    const own = await home(at);
    const waiting = await dial(at);
    waiting.write(relayLine({ said: "dial", home: own.pin }));
    expect((await line(waiting)).line).toEqual({ said: "no", why: "late" });
  });

  it("refuses a line it cannot read, and a device past what one computer may have waiting", async () => {
    const at = await relay({ limits: { waitingPerHome: 1 } });
    const stranger = await dial(at);
    stranger.write("GET / HTTP/1.1\r\n");
    expect((await line(stranger)).line).toEqual({ said: "no", why: "malformed" });

    const own = await home(at);
    const first = await dial(at);
    first.write(relayLine({ said: "dial", home: own.pin }));
    await line(own.control);
    const second = await dial(at);
    second.write(relayLine({ said: "dial", home: own.pin }));
    expect((await line(second)).line).toEqual({ said: "no", why: "busy" });
  });

  it("refuses more sockets from one address than its limit", async () => {
    const at = await relay({ limits: { perAddress: 1 } });
    await dial(at);
    const over = await dial(at);
    expect((await line(over)).line).toEqual({ said: "no", why: "busy" });
  });

  it("lets the newest proof of a key take its place, and tells waiting devices a computer that went is away", async () => {
    const at = await relay();
    const identity = createKeyIdentity("home");
    const first = await home(at, identity);
    const again = await home(at, identity);
    expect(again.answer).toEqual({ said: "ready" });
    // The older connection is let go.
    await closings.get(first.control);
    expect(at.homes()).toEqual([again.pin]);

    const device = await dial(at);
    device.write(relayLine({ said: "dial", home: again.pin }));
    await line(again.control);
    again.control.destroy();
    expect((await line(device)).line).toEqual({ said: "no", why: "away" });
  });
});
