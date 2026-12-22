// INA-12: the home sends a work computer its inverse link only when that computer lists the change.
import type { CustomLinkMirror } from "@shared/customLink";
import type { DeviceView } from "@shared/devices";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { expect, it, vi } from "vitest";
import type { WorkDeviceContact } from "../connection/connection";
import { DeviceSignIns } from "./deviceSignIns";

/**
 * Intent: INA-12's "mirror the inverse on the work computer through a new
 * inf:sign-ins:custom-link contract change" — a computer that lists the
 * change says `customLink` in its sign-ins view and takes the order; an
 * older one is offered no link and is sent the order never.
 * Real parts: the home's `DeviceSignIns`. Stand-ins: the device link, called
 * directly, and the computer's answer, which the helper's own test owns.
 */

const MINI: DeviceView = { id: "mini", kind: "work", name: "Mac mini", pairedAt: 1 };
const REMOTE = "fm-custom-88c3cd5180626d69";
const HOME = "fm-custom-173241c7acccedc0";
const MIRROR: CustomLinkMirror = {
  remoteProviderId: REMOTE,
  homeProviderId: HOME,
  models: [
    {
      homeModelId: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
      remoteModelId: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
    },
  ],
};

function world(changes: string[]) {
  const ask = vi.fn(async (_deviceId: string, channel: string, _args: unknown[]) =>
    channel === "inf:sign-ins:list"
      ? { providers: [], accounts: [], quota: null, custom: [], served: [] }
      : { ok: true },
  );
  let contactOf: ((contact: WorkDeviceContact) => void) | undefined;
  const signIns = new DeviceSignIns({
    devices: () => [MINI],
    work: {
      ask,
      onWorkDevice: (listener) => {
        contactOf = listener;
        return () => {};
      },
      inReach: () => true,
      version: () => ({ contract: PROTOCOL_VERSION, takesWork: true, changes: [...changes] }),
    },
    emit: () => {},
    broadcastEvent: () => {},
  });
  return {
    changes,
    ask,
    signIns,
    contact: (contact: WorkDeviceContact) => contactOf?.(contact),
  };
}

it("offers no link and sends no order to a computer without the custom-link change", async () => {
  const { signIns, ask } = world([]);
  try {
    await signIns.refresh(MINI.id);
    expect(signIns.view()[0]?.customLink).toBeUndefined();
    await expect(signIns.setCustomLink(MINI.id, REMOTE, MIRROR)).rejects.toThrow(
      "Update Infinitary on Mac mini to link custom connections.",
    );
    expect(ask.mock.calls.some(([, channel]) => channel === "inf:sign-ins:custom-link")).toBe(
      false,
    );
  } finally {
    signIns.dispose();
  }
});

it("sends the inverse link once the computer lists the change and reports the arrival", async () => {
  const { changes, signIns, ask } = world([]);
  try {
    await signIns.refresh(MINI.id);
    changes.push("custom-link");
    expect(signIns.view()[0]?.customLink).toBe(true);
    await expect(signIns.setCustomLink(MINI.id, REMOTE, MIRROR)).resolves.toEqual({ ok: true });
    expect(ask).toHaveBeenCalledWith(MINI.id, "inf:sign-ins:custom-link", [REMOTE, MIRROR]);
    await expect(signIns.setCustomLink(MINI.id, REMOTE, null)).resolves.toEqual({ ok: true });
    expect(ask).toHaveBeenCalledWith(MINI.id, "inf:sign-ins:custom-link", [REMOTE, null]);
  } finally {
    signIns.dispose();
  }
});
