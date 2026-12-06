import type { DeviceView } from "@shared/devices";
import type { DeviceTailscale, TailscaleStatus } from "@shared/tailscale";
import { WINDOW_ASK_WORDS } from "@shared/windowAsks";
import { describe, expect, it, vi } from "vitest";
import { DeviceTailscaleHub } from "./deviceTailscale";

function makeDevice(overrides: Partial<DeviceView> & { id: string; name: string }): DeviceView {
  return {
    kind: "work",
    inReach: true,
    pairedAt: 1,
    lastSeenAt: 1,
    ...overrides,
  } as DeviceView;
}

const RUNNING: TailscaleStatus = {
  enabled: true,
  state: "running",
  available: true,
  dnsName: "infinitary-mini.tail.ts.net",
  ips: ["100.64.0.10"],
};

const NEEDS_LOGIN: TailscaleStatus = {
  enabled: true,
  state: "needs-login",
  available: true,
  authUrl: "https://login.tailscale.com/a/abc123",
  ips: [],
};

const OFF: TailscaleStatus = {
  enabled: false,
  state: "off",
  available: true,
  ips: [],
};

describe("DeviceTailscaleHub", () => {
  it("controls a headless work computer via work orders and emits live status updates", async () => {
    const devices: DeviceView[] = [makeDevice({ id: "work-1", name: "Linux Box", kind: "work" })];
    const emitted: DeviceTailscale[][] = [];
    const workAsk = vi.fn(async (_id: string, channel: string, args: unknown) => {
      if (channel === "inf:tailscale:set" && (args as [{ enabled: boolean }])[0].enabled) {
        return NEEDS_LOGIN;
      }
      return OFF;
    });
    const viewAsk = vi.fn();

    const hub = new DeviceTailscaleHub({
      devices: () => devices,
      work: { ask: workAsk, inReach: (id) => id === "work-1" },
      hasView: () => false,
      viewWindows: { ask: viewAsk },
      emit: (_channel, payload) => emitted.push(payload as DeviceTailscale[]),
    });

    const started = await hub.setEnabled("work-1", true);
    expect(started).toEqual(NEEDS_LOGIN);
    expect(workAsk).toHaveBeenCalledWith("work-1", "inf:tailscale:set", [{ enabled: true }]);
    expect(viewAsk).not.toHaveBeenCalled();
    expect(hub.list()).toEqual([{ deviceId: "work-1", status: NEEDS_LOGIN }]);

    // Remote work computer finishes browser sign-in and pushes live status.
    hub.reportedFromWork("work-1", RUNNING);
    expect(hub.list()).toEqual([{ deviceId: "work-1", status: RUNNING }]);
    expect(emitted.at(-1)).toEqual([{ deviceId: "work-1", status: RUNNING }]);

    // Remote logout routes through work orders.
    const loggedOut = await hub.logout("work-1");
    expect(loggedOut).toEqual(OFF);
    expect(workAsk).toHaveBeenCalledWith("work-1", "inf:tailscale:logout", []);
  });

  it("controls a connected controlling computer via ViewWindows and prefers window over work on a dual-role mac", async () => {
    const devices: DeviceView[] = [
      makeDevice({ id: "mac-1", name: "Studio", kind: "mac" }),
      makeDevice({ id: "view-1", name: "Air", kind: "view" }),
    ];
    let macWindowOpen = true;
    const workAsk = vi.fn(async () => OFF);
    const viewAsk = vi.fn(async (target: { deviceId: string }, channel: string) => {
      if (channel === "inf:devices:local-tailscale:set") {
        return { result: target.deviceId === "mac-1" ? RUNNING : NEEDS_LOGIN };
      }
      return { result: OFF };
    });

    const hub = new DeviceTailscaleHub({
      devices: () => devices,
      work: { ask: workAsk, inReach: (id) => id === "mac-1" },
      hasView: (id) => id === "view-1" || (id === "mac-1" && macWindowOpen),
      viewWindows: { ask: viewAsk },
      emit: () => undefined,
    });

    // View-only computer routes through ViewWindows.
    expect(await hub.setEnabled("view-1", true)).toEqual(NEEDS_LOGIN);
    expect(viewAsk).toHaveBeenCalledWith(
      { deviceId: "view-1", name: "Air" },
      "inf:devices:local-tailscale:set",
      [{ enabled: true }],
    );

    // Dual-role Mac with window open prefers ViewWindows and ignores passive work report.
    expect(await hub.setEnabled("mac-1", true)).toEqual(RUNNING);
    expect(workAsk).not.toHaveBeenCalled();
    hub.reportedFromWork("mac-1", OFF);
    expect(hub.list().find((entry) => entry.deviceId === "mac-1")?.status).toEqual(RUNNING);

    // Once the Mac's window closes, control falls back to the work connection.
    macWindowOpen = false;
    expect(await hub.logout("mac-1")).toEqual(OFF);
    expect(workAsk).toHaveBeenCalledWith("mac-1", "inf:tailscale:logout", []);
  });

  it("falls back to work when ViewWindows reports no capable window, refuses phones/offline devices, and prunes removed devices", async () => {
    let devices: DeviceView[] = [
      makeDevice({ id: "mac-old", name: "Old Mac", kind: "mac" }),
      makeDevice({ id: "phone-1", name: "iPhone", kind: "view", system: "ios" }),
      makeDevice({ id: "offline-1", name: "Offline Box", kind: "work", inReach: false }),
    ];
    const workAsk = vi.fn(async () => RUNNING);
    const viewAsk = vi.fn(async (target: { name: string }) => {
      throw new Error(WINDOW_ASK_WORDS.noWindow(target.name));
    });

    const hub = new DeviceTailscaleHub({
      devices: () => devices,
      work: { ask: workAsk, inReach: (id) => id === "mac-old" },
      hasView: (id) => id === "mac-old",
      viewWindows: { ask: viewAsk },
      emit: () => undefined,
    });

    expect(await hub.setEnabled("mac-old", true)).toEqual(RUNNING);
    expect(workAsk).toHaveBeenCalledWith("mac-old", "inf:tailscale:set", [{ enabled: true }]);

    await expect(hub.setEnabled("phone-1", true)).rejects.toThrow(/phones/i);
    await expect(hub.setEnabled("offline-1", true)).rejects.toThrow(/not connected/i);
    await expect(hub.setEnabled("missing", true)).rejects.toThrow(/no longer paired/i);

    // Removing the device prunes its status.
    devices = [];
    hub.devicesChanged();
    expect(hub.list()).toEqual([]);
  });
});
