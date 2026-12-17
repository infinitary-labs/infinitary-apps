import type { DeviceView } from "@shared/devices";
import type { InvokeResponse } from "@shared/ipc";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { ADDRESSES, AIR, afterNextFrame, openDevices, selectDevice } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The Approves secret uses switch on a phone's row (docs/secrets.md, "Remote
 * decisions"; `phone-secret-approvals.md`): an Android app that did not say it
 * can approve shows none, so a person is never offered a switch that waits
 * for a key the app cannot offer; an iPhone, an Android app that said it can,
 * and an Android phone already set up or being asked keep theirs.
 */

const phone = (id: string, name: string, system: "ios" | "android"): DeviceView => ({
  ...AIR,
  id,
  name,
  system,
  controlling: true,
});

const IPHONE = phone("iphone", "Planning iPhone", "ios");
const PIXEL_SAYS = {
  ...phone("pixel-says", "Pixel that approves", "android"),
  approvesSecrets: true as const,
};
const PIXEL_SILENT = phone("pixel-silent", "Pixel without it", "android");
const PIXEL_SET_UP = phone("pixel-set-up", "Pixel set up before", "android");
const PIXEL_ASKED = phone("pixel-asked", "Pixel being asked", "android");

/** The switch's state on a phone's row, once the row is selected; null where it draws none. */
async function switchOn(id: string): Promise<string | null> {
  await selectDevice(id);
  await expect.poll(() => document.querySelector(`[data-device-row="${id}"]`)).not.toBeNull();
  await afterNextFrame();
  return (
    document
      .querySelector(`[data-device-row="${id}"] [data-phone-approvals]`)
      ?.getAttribute("data-phone-approvals") ?? null
  );
}

test("an Android phone whose app did not say it approves shows no switch, unless it is set up or being asked", async () => {
  const home = freshHome();
  const bridge = fakeBridge(home);
  bridge.answer("inf:devices:list", [
    AIR,
    IPHONE,
    PIXEL_SAYS,
    PIXEL_SILENT,
    PIXEL_SET_UP,
    PIXEL_ASKED,
  ]);
  bridge.answer("inf:devices:addresses", ADDRESSES);
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer("inf:devices:nearby", { state: "off", user: null, macs: [] });
  bridge.answer("inf:secrets:shown", { shown: true });
  bridge.answer("inf:secrets:view", {
    ...(home["inf:secrets:view"] as InvokeResponse<"inf:secrets:view">),
    availability: "available",
    allows: "here",
    devices: [
      {
        device: "key-1",
        label: "Pixel set up before",
        generation: 1,
        code: "1234 5678",
        paired: PIXEL_SET_UP.id,
      },
    ],
    phones: [{ paired: PIXEL_ASKED.id, state: "waiting" }],
  });
  await openSize();
  await openWindow(bridge);
  await openDevices();
  // The iPhone's switch proves the Secrets view has arrived before the absent one is read.
  await expect.poll(() => switchOn(IPHONE.id)).toBe("off");
  expect(await switchOn(PIXEL_SAYS.id)).toBe("off");
  expect(await switchOn(PIXEL_SILENT.id)).toBeNull();
  expect(await switchOn(PIXEL_SET_UP.id)).toBe("on");
  expect(await switchOn(PIXEL_ASKED.id)).toBe("waiting");
});
