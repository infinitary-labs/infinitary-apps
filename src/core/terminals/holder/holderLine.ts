import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";
import { join } from "node:path";
import { z } from "zod";

/**
 * What a service and its terminals' holder say to each other
 * (docs/terminals.md, "The holder"): lines of JSON over this computer's
 * loopback, after each proved to the other that it read the holder's record,
 * which only this account can.
 */

/**
 * Raised when a service of an earlier version could no longer use a holder, or
 * a holder a service. A record of any number keeps the names below: a service
 * that cannot speak to a holder still ends it by its program.
 */
export const HOLDER_PROTOCOL = 1;

/**
 * The folders of a data folder where each holder keeps its record: the
 * service's, and those of a window that opens its own terminals beside the
 * first mate it controls.
 */
export const SERVICE_HOLDERS = "terminal-holders";
export const WINDOW_HOLDERS = "window-terminal-holders";
export const HOLDER_FOLDERS = [SERVICE_HOLDERS, WINDOW_HOLDERS] as const;

export const holderRecordSchema = z.object({
  protocol: z.number().int(),
  /** The app version it runs, which opens new terminals only for a service of the same one. */
  build: z.string(),
  pid: z.number().int().positive(),
  birth: z.string().optional(),
  port: z.number().int().positive(),
  key: z.string().min(32),
  /** The program it runs from, whose folder a Windows PC keeps while it runs. */
  program: z.string(),
});
export type HolderRecord = z.infer<typeof holderRecordSchema>;

export const holderRecordPath = (folder: string, id: string): string => join(folder, `${id}.json`);

/** The longest line of a proof, and the longest of an ask or answer: a whole kept screen in color. */
const PROOF_CHARS = 1024;
const LINE_CHARS = 64 * 1024 * 1024;

export type Side = "service" | "holder";

export const freshNonce = (): string => randomBytes(32).toString("base64url");

/** What `side` shows to prove it holds the key, for this one connection. */
export function proof(key: string, side: Side, holderNonce: string, serviceNonce: string): string {
  return createHmac("sha256", key)
    .update(`${side}\n${holderNonce}\n${serviceNonce}`)
    .digest("base64url");
}

export function proves(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** One end of a connection: whole lines in, in order, and lines out. */
export class JsonLines {
  private rest: string[] = [];
  private length = 0;
  private limit = PROOF_CHARS;

  constructor(
    readonly socket: Socket,
    private hear: (line: Record<string, unknown>) => void,
  ) {
    socket.setNoDelay(true);
    socket.setEncoding("utf8");
    // What ends a connection is its close; an error alone says nothing more.
    socket.on("error", () => {});
    socket.on("data", (piece) => this.take(String(piece)));
  }

  /** Both sides proved themselves: `hear` takes the asks or answers from here on. */
  trusted(hear: (line: Record<string, unknown>) => void): void {
    this.limit = LINE_CHARS;
    this.hear = hear;
  }

  private take(piece: string): void {
    const parts = piece.split("\n");
    for (const [at, part] of parts.entries()) {
      this.rest.push(part);
      this.length += part.length;
      if (this.length > this.limit) {
        this.socket.destroy();
        return;
      }
      if (at === parts.length - 1) return;
      const line = this.rest.join("");
      this.rest = [];
      this.length = 0;
      try {
        this.hear(JSON.parse(line));
      } catch {
        this.socket.destroy();
      }
      if (this.socket.destroyed) return;
    }
  }

  say(line: Record<string, unknown>): void {
    if (this.socket.writable) this.socket.write(`${JSON.stringify(line)}\n`);
  }
}
