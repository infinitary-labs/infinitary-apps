import { existsSync, readFileSync } from "node:fs";
import type { Socket } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { DEFAULT_TAILSCALE_STATUS, type TailscaleStatus } from "@shared/tailscale";
import type { DialOptions } from "../devices/dial";
import { resolveTailscaleBinary, type TailscaleBinaryLocation } from "./binary";
import {
  dialTailscaleProxy,
  TAILSCALE_DIAL_PROXY_FILE,
  TailscaleService,
} from "./tailscaleService";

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

function readLiveDialProxy(dataDir: string): { addr: string; token: string } | null {
  const proxyFile = join(dataDir, "tailscale", TAILSCALE_DIAL_PROXY_FILE);
  if (!existsSync(proxyFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(proxyFile, "utf8")) as {
      addr?: unknown;
      token?: unknown;
    };
    if (typeof parsed.addr === "string" && typeof parsed.token === "string") {
      return { addr: parsed.addr, token: parsed.token };
    }
  } catch {
    // Ignore stale/corrupt proxy file; caller will fall back to starting its own helper.
  }
  return null;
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
  /**
   * When true (work helper on a computer that may also have the controlling
   * window open), tries the live `dial-proxy.json` in `userDataDir/tailscale`
   * before starting its own helper so only one helper runs per state folder.
   */
  readonly preferExistingProxy?: boolean;
}

export type ClientTailscaleDialer = {
  readonly status: () => TailscaleStatus;
  readonly setEnabled: (enabled: boolean) => Promise<TailscaleStatus>;
  readonly logout: () => Promise<TailscaleStatus>;
  readonly subscribe: (listener: (status: TailscaleStatus) => void) => () => void;
  readonly startIfEnabled: () => Promise<void>;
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
 * Dial-only `TailscaleService` controller for a controlling computer or work
 * computer. Shares one `<userDataDir>/tailscale` state folder per computer:
 * a controlling computer toggles and signs it in from Settings -> Devices, and
 * the work helper on that computer reuses the running helper's `dial-proxy.json`
 * when the window is open or starts a single dial-only helper on the same state
 * folder when running headless.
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
  let unsubService: (() => void) | null = null;
  const listeners = new Set<(status: TailscaleStatus) => void>();

  const ensureService = (): TailscaleService => {
    if (!service) {
      service = new TailscaleService({
        userDataDir: options.userDataDir,
        binaryPath,
        listenPort: 0,
        computerName: options.computerName,
        readEnabled: checkEnabled,
        writeEnabled: () => {},
      });
      unsubService = service.subscribe((next) => {
        for (const listener of listeners) listener(next);
      });
    }
    return service;
  };

  const ensureReady = async (): Promise<TailscaleService> => {
    if (!binaryPath) {
      throw new Error("Built-in Tailscale helper is not available on this computer.");
    }
    if (!checkEnabled()) {
      throw new Error("Built-in Tailscale is not enabled on this computer.");
    }
    const ts = ensureService();
    if (!started) {
      started = ts.start();
    }
    await started;
    return ts;
  };

  return {
    status: () => {
      if (service) return service.status();
      return {
        ...DEFAULT_TAILSCALE_STATUS,
        enabled: checkEnabled(),
        available: binaryPath !== null,
        state: checkEnabled() ? "starting" : "off",
      };
    },
    setEnabled: async (enabled: boolean) => {
      const ts = ensureService();
      started = null;
      return ts.setEnabled(enabled);
    },
    logout: async () => {
      const ts = ensureService();
      return ts.logout();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startIfEnabled: async () => {
      if (!binaryPath || !checkEnabled()) return;
      const ts = ensureService();
      if (!started) started = ts.start();
      await started;
    },
    dial: async (target: string, timeoutMs?: number): Promise<Socket> => {
      if (!checkEnabled()) {
        throw new Error("Built-in Tailscale is not enabled on this computer.");
      }
      if (options.preferExistingProxy) {
        const proxy = readLiveDialProxy(options.userDataDir);
        if (proxy) {
          try {
            return await dialTailscaleProxy(proxy.addr, proxy.token, target, timeoutMs);
          } catch {
            // Proxy may be stale or closed; fall through to starting a single helper on this state dir.
          }
        }
      }
      const ts = await ensureReady();
      return ts.dial(target, timeoutMs);
    },
    close: async (): Promise<void> => {
      unsubService?.();
      unsubService = null;
      const current = service;
      service = null;
      started = null;
      if (current) {
        await current.close();
      }
    },
  };
}
