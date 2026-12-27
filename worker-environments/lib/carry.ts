import { connect, type Socket } from "node:net";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { mismatch } from "./schema.ts";

type Frame = { conn: string; open?: string; data?: string; end?: true };

/**
 * The orchestrator's end of its carried services: reads the relay's frames
 * from an exec stream the orchestrator holds and joins each connection to the
 * loopback port of the service it names. The caller decides which services a
 * stream may name, so a stream reaches only what its task was granted.
 * Resolves when the stream ends.
 */
export async function carryServices(
  relay: { output: Readable; input: Writable },
  services: Readonly<Record<string, number>>,
): Promise<void> {
  const open = new Map<string, Socket>();
  const send = (frame: Frame) => relay.input.write(`${JSON.stringify(frame)}\n`);
  // A relay that is gone has closed its output too, which ends the loop below.
  relay.input.on("error", () => {});

  for await (const line of createInterface({ input: relay.output })) {
    let frame: Frame;
    try {
      frame = JSON.parse(line);
    } catch {
      continue;
    }
    // Everything from inside is untrusted: a line that is not a frame does nothing.
    if (mismatch(frame, "service-frame.schema.json")) continue;
    const { conn } = frame;
    if (frame.open !== undefined) {
      if (open.has(conn)) continue;
      const port = Object.hasOwn(services, frame.open) ? services[frame.open] : undefined;
      if (port === undefined) {
        send({ conn, end: true });
        continue;
      }
      const socket = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
      open.set(conn, socket);
      socket.on("data", (data) => {
        if (send({ conn, data: data.toString("base64") })) return;
        socket.pause();
        relay.input.once("drain", () => socket.resume());
      });
      // `end` is lost when a connection fails, and `close` always comes.
      socket.on("error", () => {});
      socket.once("end", () => socket.end());
      socket.once("close", () => {
        open.delete(conn);
        send({ conn, end: true });
      });
    } else if (frame.data !== undefined) open.get(conn)?.write(Buffer.from(frame.data, "base64"));
    else open.get(conn)?.end();
  }
  for (const socket of open.values()) socket.destroy();
}
