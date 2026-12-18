import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type RelayStanding, dialAddressSchema } from "@shared/devices";
import { z } from "zod";
import type { RelayLinkState } from "../connection/relayLink";

/**
 * The relay this computer's devices reach it through from any network
 * (docs/relay.md), as pairing keeps it in `devices/relay.json`:
 * `{ "version": 1, "at": "relay.example.com:47624" }`, or `at: null` once
 * turned off. Absent, no relay is set, as on every computer until its person
 * sets one in Settings -> Devices.
 */
export const RELAY_FILE = "relay.json";
const relayFileSchema = z.strictObject({
  version: z.literal(1),
  at: dialAddressSchema.nullable(),
});

/**
 * Pairing's part for the relay: the address its person set, where the
 * connection's way out to it stands (`heard`, from `relayRoute`), and which
 * devices' newest connection in this run came through it (`came`). It
 * writes only through pairing's own writer, so pairing stays the one writer
 * over `devices/`; what it heard and which devices came through it live in
 * memory alone.
 */
export class PairingRelay {
  private saved: string | null | undefined;
  private state: RelayLinkState | null = null;
  private readonly through = new Set<string>();

  constructor(
    private readonly keep: {
      dir: () => string;
      write: (file: string, value: unknown) => void;
      changed: () => void;
      onProblem: (text: string) => void;
    },
  ) {}

  /** The relay's address, `host:port`, or null while none is set. */
  at(): string | null {
    if (this.saved === undefined) {
      this.saved = null;
      try {
        const path = join(this.keep.dir(), RELAY_FILE);
        if (existsSync(path))
          this.saved = relayFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).at;
      } catch {
        // i18n-exempt: a log line, never shown
        this.keep.onProblem("The relay this computer uses cannot be read; it uses none.");
      }
    }
    return this.saved;
  }

  /** Sets the relay, or turns it off with null; the connection follows at once. */
  set(at: string | null): void {
    if (at !== null && !dialAddressSchema.safeParse(at).success)
      throw new Error("A relay's address is a name or an address, then a colon and its port.");
    if (at === this.at()) return;
    this.keep.write(RELAY_FILE, { version: 1, at });
    this.saved = at;
    this.state = null;
    this.through.clear();
    this.keep.changed();
  }

  /** Where the way out to the relay stands now, null while none is kept. */
  heard(state: RelayLinkState | null): void {
    if (JSON.stringify(state) === JSON.stringify(this.state)) return;
    this.state = state;
    this.keep.changed();
  }

  /**
   * Notes whether a device's newest connection came through the relay, and
   * answers whether it did: a socket the relay joined says nothing of where
   * the device dialed or from, so pairing notes neither for it.
   */
  came(deviceId: string, relayed: boolean): boolean {
    if (relayed) this.through.add(deviceId);
    else this.through.delete(deviceId);
    return relayed;
  }

  /** Whether that device's newest connection in this run came through the relay. */
  throughRelay(deviceId: string): boolean {
    return this.through.has(deviceId);
  }

  /** The relay as Settings -> Devices reads it, beside where devices find this computer. */
  view(): { relay?: RelayStanding } {
    const at = this.at();
    if (!at) return {};
    const state = this.state;
    if (!state) return { relay: { at, state: "idle" } };
    return {
      relay: {
        at,
        state: state.state,
        ...(state.state === "refused" ? { refused: state.why } : {}),
      },
    };
  }
}
