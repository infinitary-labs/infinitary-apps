import { existsSync, readFileSync } from "node:fs";
import type { Socket } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import type { DialOptions } from "../devices/dial";
import { resolveTailscaleBinary, type TailscaleBinaryLocation } from "./binary";
import { TailscaleService } from "./tailscaleService";

export const TAILSCALE_ENABLED_MARKER = "enabled.json";

/**
 * Reads whether built-in Tailscale is enabled for `dataDir` without opening
 * SQLite (used by controlling and work computers that run without a home core).
 */
export function isTailscaleEnabledInDir(dataDir: string): boolean {
  const marker = join(dataDir, "tailscale", TAILSCALE_ENABLED_MARKER);
  if (!existsSync(marker)) return false;
  try {
    const parsed = JSON.parse(readFileSync(marker, "utf8")) as { enabled?: unknown };
    return parsed.enabled === true;
  } catch {
    return false;
  }
}

export interface ClientTailscaleDialerOptions {
  /** Directory whose `tailscale/` subfolder holds this computer's tsnet state. */
  readonly userDataDir: string;
  /** Path to the `infinitary-tailscale` binary, or binary lookup location. */
  readonly binaryPath?: string | null;
  readonly binaryLocation?: TailscaleBinaryLocation;
  /** Returns this computer's display name (used for `infinitary-<name>`). */
  readonly computerName: () => string;
  /** Whether built-in Tailscale is enabled for this computer (off by default). */
  readonly isEnabled?: () => boolean;
}

export type ClientTailscaleDialer = {
  readonly dial: NonNullable<DialOptions["dialTailscale"]>;
  readonly close: () => Promise<void>;
};

export function createViewTailscaleDialer(
  userDataDir: string,
  packaged: boolean,
  resourcesDir: string,
): ClientTailscaleDialer {
  return createClientTailscaleDialer({
    userDataDir,
    binaryLocation: { packaged, resourcesDir },
    computerName: () => hostname(),
  });
}

/**
 * Lazy dial-only `TailscaleService` wrapper for a controlling computer or work
 * computer. Starts `infinitary-tailscale` with `listenPort: 0` on the first
 * fallback dial only when built-in Tailscale is enabled and available, and
 * closes cleanly on shutdown or mode switch.
 */
export function createClientTailscaleDialer(
  options: ClientTailscaleDialerOptions,
): ClientTailscaleDialer {
  const checkEnabled = options.isEnabled ?? (() => isTailscaleEnabledInDir(options.userDataDir));
  const binaryPath =
    options.binaryPath !== undefined
      ? options.binaryPath
      : options.binaryLocation
        ? resolveTailscaleBinary(options.binaryLocation)
        : null;
  let service: TailscaleService | null = null;
  let started: Promise<void> | null = null;

  const ensureReady = async (): Promise<TailscaleService> => {
    if (!binaryPath) {
      throw new Error("Built-in Tailscale helper is not available on this computer.");
    }
    if (!checkEnabled()) {
      throw new Error("Built-in Tailscale is not enabled on this computer.");
    }
    if (!service) {
      service = new TailscaleService({
        userDataDir: options.userDataDir,
        binaryPath,
        listenPort: 0,
        computerName: options.computerName,
        readEnabled: () => true,
        writeEnabled: () => {},
      });
    }
    if (!started) {
      started = service.start();
    }
    await started;
    return service;
  };

  return {
    dial: async (target: string, timeoutMs?: number): Promise<Socket> => {
      const ts = await ensureReady();
      return ts.dial(target, timeoutMs);
    },
    close: async (): Promise<void> => {
      const current = service;
      service = null;
      started = null;
      if (current) {
        await current.close();
      }
    },
  };
}
