/**
 * The words a relay, a home and a device say before the relay joins two
 * sockets (docs/relay.md, "The wire"). Each is one line of ASCII ending in a
 * newline, at most `RELAY_LINE_MAX` bytes; after the relay says `OK` to a
 * device and joins its socket to a socket the home opened, it only copies
 * bytes, and those bytes are the device's own TLS 1.3 to the home.
 *
 * Plain Node loads this file in the relay program (`scripts/relay.ts`), so
 * it imports nothing through the project's aliases.
 */
import { createHash, createPublicKey, type KeyObject, sign, verify } from "node:crypto";
import type { Duplex } from "node:stream";

/** The first word of every opening line, and the wire's version. */
export const RELAY_HELLO = "INFINITARY-RELAY 1";

/** The port a relay listens on unless its person names another. */
export const RELAY_PORT = 47624;

/** The longest line either side reads before the sockets are joined. */
export const RELAY_LINE_MAX = 1024;

/** How long a line has to arrive, and how long a device waits for its home to answer the relay. */
export const RELAY_LINE_MS = 10_000;

/** How often the home says it is there, and the relay answers. */
export const RELAY_PING_MS = 30_000;

/** Why a relay refused a line: one word, the same in every language a person reads it in. */
export const RELAY_REFUSALS = [
  "malformed",
  "away",
  "busy",
  "unproven",
  "not-allowed",
  "late",
] as const;
export type RelayRefusal = (typeof RELAY_REFUSALS)[number];

/**
 * A home's pin, as the device's grant and the link carry it: SHA-256 of the
 * key's SubjectPublicKeyInfo, base64url, 43 characters.
 */
const PIN = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^[A-Za-z0-9_-]{1,700}$/;

export type RelayLine =
  | { said: "dial"; home: string }
  | { said: "home"; home: string }
  | { said: "accept"; id: string }
  | { said: "proof"; spki: string; signature: string }
  | { said: "challenge"; nonce: string }
  | { said: "ready" }
  | { said: "open"; id: string }
  | { said: "ok" }
  | { said: "no"; why: RelayRefusal }
  | { said: "ping" }
  | { said: "pong" };

/** Reads one line, without its newline; null for anything the wire does not say. */
export function readRelayLine(line: string): RelayLine | null {
  const words = line.split(" ");
  if (line.startsWith(`${RELAY_HELLO} `)) {
    const [, , verb, value, ...rest] = words;
    if (rest.length > 0 || value === undefined) return null;
    if (verb === "DIAL" && PIN.test(value)) return { said: "dial", home: value };
    if (verb === "HOME" && PIN.test(value)) return { said: "home", home: value };
    if (verb === "ACCEPT" && TOKEN.test(value)) return { said: "accept", id: value };
    return null;
  }
  const [verb, ...values] = words;
  if (verb === "PROOF" && values.length === 2 && values.every((each) => TOKEN.test(each)))
    return { said: "proof", spki: values[0] as string, signature: values[1] as string };
  if (verb === "CHALLENGE" && values.length === 1 && TOKEN.test(values[0] as string))
    return { said: "challenge", nonce: values[0] as string };
  if (verb === "OPEN" && values.length === 1 && TOKEN.test(values[0] as string))
    return { said: "open", id: values[0] as string };
  if (verb === "NO" && values.length === 1) {
    const why = RELAY_REFUSALS.find((each) => each === values[0]);
    return why ? { said: "no", why } : null;
  }
  if (values.length > 0) return null;
  if (verb === "READY") return { said: "ready" };
  if (verb === "OK") return { said: "ok" };
  if (verb === "PING") return { said: "ping" };
  if (verb === "PONG") return { said: "pong" };
  return null;
}

/** Writes one line, with its newline. */
export function relayLine(line: RelayLine): string {
  switch (line.said) {
    case "dial":
      return `${RELAY_HELLO} DIAL ${line.home}\n`;
    case "home":
      return `${RELAY_HELLO} HOME ${line.home}\n`;
    case "accept":
      return `${RELAY_HELLO} ACCEPT ${line.id}\n`;
    case "proof":
      return `PROOF ${line.spki} ${line.signature}\n`;
    case "challenge":
      return `CHALLENGE ${line.nonce}\n`;
    case "open":
      return `OPEN ${line.id}\n`;
    case "no":
      return `NO ${line.why}\n`;
    default:
      return `${line.said.toUpperCase()}\n`;
  }
}

/**
 * What a home signs to prove its key to a relay: the wire's name, the pin it
 * registers under and the relay's fresh challenge, so a signature works for
 * that relay's one challenge alone and never as anything else the key signs.
 */
function proofText(home: string, nonce: string): Buffer {
  return Buffer.from(`${RELAY_HELLO} home-proof ${home} ${nonce}`, "utf8");
}

function pinOfSpki(spki: Buffer): string {
  return createHash("sha256").update(spki).digest("base64url");
}

/** The pin a home registers under: its certificate's key, as devices pin it. */
export function homePinOf(certificatePem: string): string {
  return pinOfSpki(createPublicKey(certificatePem).export({ type: "spki", format: "der" }));
}

/**
 * The home's answer to a relay's challenge: its public key, and its
 * signature over `proofText` with its own private key (PEM).
 */
export function proveHome(
  privateKeyPem: string,
  certificatePem: string,
  nonce: string,
): { home: string; spki: string; signature: string } {
  const spki = createPublicKey(certificatePem).export({ type: "spki", format: "der" });
  const home = pinOfSpki(spki);
  const signature = sign("sha256", proofText(home, nonce), privateKeyPem).toString("base64url");
  return { home, spki: spki.toString("base64url"), signature };
}

/**
 * Whether a home's answer proves it holds the key its pin names: the public
 * key hashes to the pin, and the signature over this challenge verifies.
 */
export function homeProven(
  home: string,
  nonce: string,
  proof: { spki: string; signature: string },
): boolean {
  try {
    const spki = Buffer.from(proof.spki, "base64url");
    if (pinOfSpki(spki) !== home) return false;
    const key: KeyObject = createPublicKey({ key: spki, format: "der", type: "spki" });
    return verify("sha256", proofText(home, nonce), key, Buffer.from(proof.signature, "base64url"));
  } catch {
    return false;
  }
}

/**
 * Reads lines from a socket, or a stream that carries one, until `take` answers true, then stops reading
 * lines and hands back any bytes that came after the last line, unread, so
 * the caller joins or wraps the socket from there. Rejects on a line too
 * long, a socket that ends first, or `RELAY_LINE_MS` with no line.
 */
export function readLines(
  socket: Duplex,
  take: (line: string) => boolean,
  ms: number = RELAY_LINE_MS,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let pending = Buffer.alloc(0);
    let timer = setTimeout(() => done(new Error("No line came in time.")), ms);
    const done = (error: Error | null, rest?: Buffer) => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("close", onEnd);
      socket.off("error", onError);
      if (error) reject(error);
      else resolve(rest ?? Buffer.alloc(0));
    };
    const onEnd = () => done(new Error("The socket ended before its line."));
    const onError = (error: Error) => done(error);
    const onData = (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const end = pending.indexOf(0x0a);
        if (end < 0) {
          if (pending.length > RELAY_LINE_MAX) done(new Error("The line is too long."));
          return;
        }
        if (end > RELAY_LINE_MAX) {
          done(new Error("The line is too long."));
          return;
        }
        const line = pending.subarray(0, end).toString("latin1").replace(/\r$/, "");
        pending = pending.subarray(end + 1);
        let finished: boolean;
        try {
          finished = take(line);
        } catch (error) {
          done(error as Error);
          return;
        }
        if (finished) {
          // Bytes past the last line stay unread for whoever takes the socket on.
          socket.pause();
          done(null, pending);
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(() => done(new Error("No line came in time.")), ms);
      }
    };
    socket.on("data", onData);
    socket.once("end", onEnd);
    socket.once("close", onEnd);
    socket.once("error", onError);
    socket.resume();
  });
}
