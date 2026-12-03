import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";

type DeviceWayHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    "inf:devices:addresses" | "inf:devices:address:set" | "inf:devices:relay:set"
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * How other devices find this computer, as Settings -> Devices reads and
 * sets it (docs/devices.md, "Where devices find this Mac"; docs/relay.md).
 */
export function deviceWayHandlers(services: Pick<CoreServices, "devices">): DeviceWayHandlers {
  return {
    // Devices reads where devices find this computer: a Linux home looks at
    // its firewall again first (docs/devices.md, "A home's firewall").
    "inf:devices:addresses": () => services.devices.addressesAfterLook(),
    "inf:devices:address:set": (address) => services.devices.setAddress(address),
    // The relay devices reach this computer through from any network, or none;
    // the connection keeps or lets go its way out at once.
    "inf:devices:relay:set": (at) => {
      services.devices.relay.set(at);
      return services.devices.addresses();
    },
  };
}
