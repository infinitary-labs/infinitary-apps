import type { CustomLink } from "@shared/customLink";
import type { DeviceSignIns } from "../devices/deviceSignIns";
import type { AccountVault } from "../pi/accountVault";
import { linkConnectionsFor } from "../pi/customLinkConnections";
import { CustomLinks } from "./customLinks";

type HomeCustomLinksDeps = {
  settings: {
    getCustomLinks: () => CustomLink[];
    setCustomLinks: (links: CustomLink[]) => void;
  };
  vault: Pick<AccountVault, "customViews" | "list">;
  deviceSignIns: Pick<DeviceSignIns, "deviceIds" | "lastSaidAccounts">;
  deviceById: (deviceId: string) => { name?: string } | undefined;
  devices: {
    readable: () => boolean;
    holds: (deviceId: string) => boolean;
  };
};

/** The home computer's links, wired to the stores that own its connections and paired computers. */
export function homeCustomLinks({
  settings,
  vault,
  deviceSignIns,
  deviceById,
  devices,
}: HomeCustomLinksDeps): CustomLinks {
  return new CustomLinks({
    getLinks: () => settings.getCustomLinks(),
    setLinks: (links) => settings.setCustomLinks(links),
    home: () => linkConnectionsFor(vault.customViews(), vault.list()),
    devices: {
      ids: () => deviceSignIns.deviceIds(),
      said: (deviceId) => deviceSignIns.lastSaidAccounts(deviceId),
      nameOf: (deviceId) => deviceById(deviceId)?.name ?? deviceId,
      known: (deviceId) => !devices.readable() || devices.holds(deviceId),
    },
  });
}
