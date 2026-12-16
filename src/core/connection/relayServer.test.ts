import { connect, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { createKeyIdentity } from "../devices/identity";
import { type Relay, relayAddressKey, startRelay } from "./relayServer";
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
  const made = await startRelay({
    host: "127.0.0.1",
    port: await claimedPort(),
    log: () => {},
    ...options,
  });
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

/**
 * The next whole line on `socket`. What came past it in the same read goes
 * back on the socket, so the next read starts there however TCP cut the bytes.
 */
async function line(socket: Socket): Promise<{ line: RelayLine | null }> {
  let read: RelayLine | null = null;
  const rest = await readLines(socket, (text) => {
    read = readRelayLine(text);
    return true;
  });
  if (rest.length > 0) socket.unshift(rest);
  return { line: read };
}

/** The id of the next `OPEN` on a computer's connection that asks for a device other than `skip`. */
async function nextOpen(control: Socket, skip?: string): Promise<string> {
  for (;;) {
    const said = (await line(control)).line;
    if (said?.said === "open" && said.id !== skip) return said.id;
  }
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

  it("refuses more sockets at once than its limit, from everywhere", async () => {
    const at = await relay({ limits: { sockets: 1 } });
    await dial(at);
    const over = await dial(at);
    expect((await line(over)).line).toEqual({ said: "no", why: "busy" });
  });

  it("counts a waiting device in a computer's joined places, and one address's devices apart", async () => {
    const at = await relay({ limits: { joinedPerHome: 1 } });
    const own = await home(at);
    const first = await dial(at);
    first.write(relayLine({ said: "dial", home: own.pin }));
    await line(own.control);
    const second = await dial(at);
    second.write(relayLine({ said: "dial", home: own.pin }));
    expect((await line(second)).line).toEqual({ said: "no", why: "busy" });

    const shared = await relay({ limits: { perAddressPerHome: 1 } });
    const other = await home(shared);
    const one = await dial(shared);
    one.write(relayLine({ said: "dial", home: other.pin }));
    await line(other.control);
    const two = await dial(shared);
    two.write(relayLine({ said: "dial", home: other.pin }));
    expect((await line(two)).line).toEqual({ said: "no", why: "busy" });
  });

  it("registers no more computers than its limit, however many prove at once", async () => {
    const at = await relay({ limits: { homes: 1 } });
    const asking = await Promise.all(
      ["one", "two"].map(async (name) => {
        const identity = createKeyIdentity(name);
        const control = await dial(at);
        control.write(relayLine({ said: "home", home: homePinOf(identity.cert) }));
        const asked = await line(control);
        if (asked.line?.said !== "challenge") throw new Error("no challenge");
        return { control, identity, nonce: asked.line.nonce };
      }),
    );
    const answers = await Promise.all(
      asking.map(async ({ control, identity, nonce }) => {
        const proof = proveHome(identity.key, identity.cert, nonce);
        control.write(relayLine({ said: "proof", spki: proof.spki, signature: proof.signature }));
        return (await line(control)).line;
      }),
    );
    expect(answers).toEqual(
      expect.arrayContaining([{ said: "ready" }, { said: "no", why: "busy" }]),
    );
    expect(at.homes()).toHaveLength(1);
  });

  it("answers a ping that came with the proof", async () => {
    const at = await relay();
    const identity = createKeyIdentity("home");
    const control = await dial(at);
    control.write(relayLine({ said: "home", home: homePinOf(identity.cert) }));
    const asked = await line(control);
    if (asked.line?.said !== "challenge") throw new Error("no challenge");
    const proof = proveHome(identity.key, identity.cert, asked.line.nonce);
    control.write(
      relayLine({ said: "proof", spki: proof.spki, signature: proof.signature }) +
        relayLine({ said: "ping" }),
    );
    let said: (RelayLine | null)[] = [];
    await readLines(control, (text) => {
      said = [...said, readRelayLine(text)];
      return said.length === 2;
    });
    expect(said).toEqual([{ said: "ready" }, { said: "pong" }]);
  });

  it("gives a computer back the places a device took under its older connection", async () => {
    const at = await relay({ limits: { waitingPerHome: 1 } });
    const identity = createKeyIdentity("home");
    const first = await home(at, identity);
    const early = await dial(at);
    early.write(relayLine({ said: "dial", home: first.pin }));
    const earlyId = await nextOpen(first.control);
    const again = await home(at, identity);
    early.destroy();
    await closings.get(early);

    // The newer connection is also asked for the early device, which is gone:
    // only an ask for the later one shows its place came back.
    const later = await dial(at);
    later.write(relayLine({ said: "dial", home: again.pin }));
    const outcome = await Promise.race([
      line(later).then((heard) => heard.line),
      nextOpen(again.control, earlyId).then((id) => ({ said: "open", id })),
    ]);
    expect(outcome).toMatchObject({ said: "open" });
  });

  it("keeps a computer's joined places counted after its connection goes and it registers again", async () => {
    const at = await relay({ limits: { joinedPerHome: 1 } });
    const identity = createKeyIdentity("home");
    const first = await home(at, identity);
    const device = await dial(at);
    device.write(relayLine({ said: "dial", home: first.pin }));
    const opened = await line(first.control);
    const id = opened.line?.said === "open" ? opened.line.id : "";
    const homeSide = await dial(at);
    homeSide.write(relayLine({ said: "accept", id }));
    expect((await line(device)).line).toEqual({ said: "ok" });

    first.control.destroy();
    await expect.poll(() => at.homes()).toEqual([]);
    const again = await home(at, identity);
    expect(again.answer).toEqual({ said: "ready" });
    const second = await dial(at);
    second.write(relayLine({ said: "dial", home: again.pin }));
    expect((await line(second)).line).toEqual({ said: "no", why: "busy" });

    // Once the joined device goes, its place is free again.
    device.destroy();
    await closings.get(homeSide);
    const third = await dial(at);
    third.write(relayLine({ said: "dial", home: again.pin }));
    expect((await line(again.control)).line).toMatchObject({ said: "open" });
  });

  it("lets a computer go that says a line longer than the wire allows", async () => {
    const at = await relay();
    const own = await home(at);
    own.control.write(`${"A".repeat(2_000)}\n`);
    await closings.get(own.control);
    expect(at.homes()).toEqual([]);
  });

  it("lets the newest proof of a key take its place, and tells waiting devices a computer that went is away", async () => {
    // One device may wait at a time, so the place an away device held must come back.
    const at = await relay({ limits: { waitingPerHome: 1 } });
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

    const back = await home(at, identity);
    const next = await dial(at);
    next.write(relayLine({ said: "dial", home: back.pin }));
    expect((await line(back.control)).line?.said).toBe("open");
  });

  it("hands a device still waiting to the newer proof of its computer's key", async () => {
    const at = await relay();
    const identity = createKeyIdentity("home");
    const first = await home(at, identity);
    const device = await dial(at);
    device.write(relayLine({ said: "dial", home: first.pin }));
    const asked = await line(first.control);
    expect(asked.line?.said).toBe("open");

    // The older connection never answers: the newer one is asked for the same device.
    const again = await home(at, identity);
    const opened = (await line(again.control)).line;
    expect(opened).toEqual(asked.line);
    const id = opened?.said === "open" ? opened.id : "";
    const homeSide = await dial(at);
    homeSide.write(relayLine({ said: "accept", id }));
    expect((await line(device)).line).toEqual({ said: "ok" });
  });
});

describe("what the relay counts a peer's address by", () => {
  it("counts IPv4 as it is and IPv6 by its /64, however it is written", () => {
    expect(relayAddressKey("203.0.113.7")).toBe("203.0.113.7");
    expect(relayAddressKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(relayAddressKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(relayAddressKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(relayAddressKey("2001:0db8:0001:0002:0:0:0:9")).toBe("2001:db8:1:2::/64");
    expect(relayAddressKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(relayAddressKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(relayAddressKey("::1")).toBe("0:0:0:0::/64");
    expect(relayAddressKey("::ffff:cb00:7107")).toBe("203.0.113.7");
    expect(relayAddressKey("0:0:0:0:0:ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(relayAddressKey("::a:b:c:1.2.3.4")).toBe("0:0:0:a::/64");
  });
});
