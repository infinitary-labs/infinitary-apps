import type { CoreServices } from "../coreServices";

export function integrationSettingsHandlers(services: Pick<CoreServices, "integrations">) {
  return {
    "inf:integrations:list": () => services.integrations.view(),
    "inf:integrations:inbox-present": () => services.integrations.hasInbox(),
    "inf:integrations:places": () => services.integrations.places(),
  };
}
