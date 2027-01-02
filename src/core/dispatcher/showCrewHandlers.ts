import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { Appearance } from "@shared/preferences";
import { showCrewValue } from "@shared/settingValues";
import type { CoreServices } from "../coreServices";

type ShowCrewHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    "inf:settings:crew-animation:get" | "inf:settings:crew-animation:set"
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * Whether the middle draws the crew animation (docs/crew-orbits.md, "Showing
 * and hiding the crew"), which the phone's Appearance reads and sets. A set
 * goes through `setLook`, the look's own dispatched write, so every window
 * hears the new look and the trail says the change once, as a window's own
 * switch does.
 */
export function showCrewHandlers(
  services: CoreServices,
  setLook: (look: Appearance) => Promise<Appearance>,
): ShowCrewHandlers {
  return {
    "inf:settings:crew-animation:get": () => showCrewValue(services.settings.getAppearance()),
    "inf:settings:crew-animation:set": async ({ visible }) =>
      showCrewValue(await setLook({ ...services.settings.getAppearance(), showCrew: visible })),
  };
}
