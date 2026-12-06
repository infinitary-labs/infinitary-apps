import { type DeviceView, isPhone } from "@shared/devices";
import {
  type DeviceTailscale,
  type TailscaleStatus,
  tailscaleStatusSchema,
} from "@shared/tailscale";
import { WINDOW_ASK_WORDS } from "@shared/windowAsks";
import type { CoreEventSink } from "../events";
import type { WorkDevices } from "../placed/workDevices";
import type { ViewWindows } from "../viewWindows";

export type DeviceTailscaleHubOptions = {
  devices: () => DeviceView[];
  home?: Pick<import("./tailscaleService").TailscaleService, "setEnabled" | "logout">;
  work: Pick<WorkDevices, "ask" | "inReach">;
  hasView: (deviceId: string) => boolean;
  viewWindows: Pick<ViewWindows, "ask">;
  emit: CoreEventSink;
};

/**
 * Coordinates built-in Tailscale controls across every connected desktop
 * computer (`view`, `mac`, `work`) so the home app or any controlling app can
 * turn built-in Tailscale on/off, receive live sign-in links (`authUrl`), and
 * sign out through one consistent flow.
 *
 * Routing order for a connected computer:
 * 1. Connected controlling window via `ViewWindows` (`inf:devices:local-tailscale:*`),
 *    since an open window owns `<userData>/tailscale` via `owner.json`.
 * 2. Connected work helper via `WorkDevices.ask` (`inf:tailscale:*`), used for
 *    headless work computers or Macs whose window is closed.
 */
export class DeviceTailscaleHub {
  private readonly statuses = new Map<string, TailscaleStatus>();
  private lastEmitted = "[]";

  constructor(private readonly options: DeviceTailscaleHubOptions) {}

  list(): DeviceTailscale[] {
    const out: DeviceTailscale[] = [];
    for (const device of this.options.devices()) {
      if (isPhone(device)) continue;
      const status = this.statuses.get(device.id);
      if (status) out.push({ deviceId: device.id, status });
    }
    return out;
  }

  reportedFromView(id: string, status: TailscaleStatus): void {
    const device = this.options.devices().find((d) => d.id === id);
    if (!device || isPhone(device)) return;
    this.statuses.set(id, tailscaleStatusSchema.parse(status));
    this.emitIfChanged();
  }

  reportedFromWork(id: string, status: TailscaleStatus): void {
    const device = this.options.devices().find((d) => d.id === id);
    if (!device || isPhone(device)) return;
    // When a controlling window is currently open on the same computer, that
    // window owns userData/tailscale and reports live state directly.
    if (this.options.hasView(id) && this.statuses.has(id)) return;
    this.statuses.set(id, tailscaleStatusSchema.parse(status));
    this.emitIfChanged();
  }

  devicesChanged(): void {
    const valid = new Set(
      this.options
        .devices()
        .filter((d) => !isPhone(d))
        .map((d) => d.id),
    );
    let changed = false;
    for (const id of [...this.statuses.keys()]) {
      if (!valid.has(id)) {
        this.statuses.delete(id);
        changed = true;
      }
    }
    if (changed) this.emitIfChanged();
  }

  async setEnabled(target: string | undefined, enabled: boolean): Promise<TailscaleStatus> {
    if (!target) {
      if (!this.options.home) throw new Error("Home Tailscale service is not configured.");
      return this.options.home.setEnabled(enabled);
    }
    return this.runOnDevice(
      target,
      "inf:devices:local-tailscale:set",
      [{ enabled }],
      "inf:tailscale:set",
      [{ enabled }],
    );
  }

  async logout(target?: string): Promise<TailscaleStatus> {
    if (!target) {
      if (!this.options.home) throw new Error("Home Tailscale service is not configured.");
      return this.options.home.logout();
    }
    return this.runOnDevice(
      target,
      "inf:devices:local-tailscale:logout",
      [],
      "inf:tailscale:logout",
      [],
    );
  }

  private async runOnDevice(
    deviceId: string,
    windowChannel: "inf:devices:local-tailscale:set" | "inf:devices:local-tailscale:logout",
    windowArgs: readonly unknown[],
    workChannel: "inf:tailscale:set" | "inf:tailscale:logout",
    workArgs: readonly unknown[],
  ): Promise<TailscaleStatus> {
    const device = this.options.devices().find((d) => d.id === deviceId);
    if (!device) throw new Error("That computer is no longer paired.");
    if (isPhone(device)) {
      throw new Error("Built-in Tailscale for phones is not available yet.");
    }

    if (this.options.hasView(deviceId)) {
      try {
        const { result } = await this.options.viewWindows.ask(
          { deviceId: device.id, name: device.name },
          windowChannel,
          windowArgs,
        );
        return this.record(deviceId, result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Fall through to work connection only if no window was reachable/capable.
        if (
          msg !== WINDOW_ASK_WORDS.noWindow(device.name) ||
          !this.options.work.inReach(deviceId)
        ) {
          throw err;
        }
      }
    }

    if (this.options.work.inReach(deviceId)) {
      const raw = await this.options.work.ask(deviceId, workChannel, workArgs);
      return this.record(deviceId, raw);
    }

    throw new Error(`${device.name} is not connected right now.`);
  }

  private record(deviceId: string, raw: unknown): TailscaleStatus {
    const parsed = tailscaleStatusSchema.parse(raw);
    this.statuses.set(deviceId, parsed);
    this.emitIfChanged();
    return parsed;
  }

  private emitIfChanged(): void {
    const next = this.list();
    const serialized = JSON.stringify(next);
    if (serialized === this.lastEmitted) return;
    this.lastEmitted = serialized;
    this.options.emit("inf:devices:tailscale:devices", next);
  }
}
