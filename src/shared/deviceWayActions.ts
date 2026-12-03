import { z } from "zod";
import type { ActionLine } from "./actions";
import { HERE } from "./deviceNames";
import type { CoreInvokeChannel } from "./ipc";

/**
 * How devices find this computer (docs/devices.md, "Where devices find this
 * Mac"; docs/relay.md): lines the first mate reads and only hands over, so
 * each choice stays the captain's own in Settings -> Devices. The words are
 * served to the first mate, never shown, and stay English.
 */
function handedOver(line: string, channel: CoreInvokeChannel, done: string): ActionLine {
  return {
    area: "general",
    tier: "hands",
    line,
    channels: [channel],
    handover: "devices",
    alwaysTrail: true,
    change: null,
    current: null,
    value: z.strictObject({}),
    toRequest: () => [],
    readValue: () => ({}),
    done: () => done,
  };
}

export const deviceWayLines = {
  "device-address": handedOver(
    // i18n-exempt: served to the first mate, never shown
    `A link carries every address ${HERE.this} has. There is nothing to choose in Settings → Devices.`,
    "inf:devices:address:set",
    // i18n-exempt: served to the first mate, never shown
    `changed where devices find ${HERE.this}`,
  ),
  "device-relay": handedOver(
    // i18n-exempt: served to the first mate, never shown
    `Devices reach ${HERE.this} from any network only through a relay the captain runs on a server of their own, which carries only their encrypted connection. The captain sets or turns it off in Settings → Devices, under Over the internet; offer that, never choose a relay.`,
    "inf:devices:relay:set",
    // i18n-exempt: served to the first mate, never shown
    `changed the relay devices reach ${HERE.this} through`,
  ),
} satisfies Record<string, ActionLine>;
