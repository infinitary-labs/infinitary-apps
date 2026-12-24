import { type DeviceView, deviceViewSchema } from "@shared/devices";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// Whether a phone's app can approve secret uses (`phone-secret-approvals`):
// a view from before reads a device strictly, so it is never answered or
// pushed a phone's `approvesSecrets`; a view naming the change reads it.
it("leaves whether a phone approves out of the list for a view without the change", async () => {
  const pixel: DeviceView = {
    id: "pixel",
    kind: "view",
    name: "Pixel",
    system: "android",
    approvesSecrets: true,
    pairedAt: 1_000,
    inReach: true,
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:devices:list") return [pixel];
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: ["android-system"] });
  const current = await connectClient(grant, {
    changes: ["android-system", "phone-secret-approvals"],
  });
  const olderList = z.array(deviceViewSchema.omit({ approvesSecrets: true }));
  const { approvesSecrets: _said, ...without } = pixel;
  expect(olderList.parse(await older.invoke("inf:devices:list", []))).toEqual([without]);
  expect(await current.invoke("inf:devices:list", [])).toEqual([pixel]);
  at.events.emit("inf:devices", [pixel]);
  const pushed = await older.push((push) => push.channel === "inf:devices");
  expect(olderList.parse(pushed.payload)).toEqual([without]);
  expect((await current.push((push) => push.channel === "inf:devices")).payload).toEqual([pixel]);
  await older.close();
  await current.close();
});
