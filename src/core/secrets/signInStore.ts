import type { SignInStore } from "@shared/integrations";
import type { SecretStore, SecretsView } from "@shared/secrets";

/**
 * Whether Secrets can keep a new sign-in now, or the one thing in the way
 * (docs/integrations.md, "From a phone"). Storage that was never set up is
 * ready where its store is: keeping the first key sets it up. `needs` is the
 * store as a phone's Secrets approvals reads it (`storeNeeds`), so the two
 * agree on a keyring whose password the phone can type.
 */
export function signInStoreOf(
  view: Pick<SecretsView, "availability" | "setup" | "restart" | "unanswered">,
  needs?: Pick<SecretStore, "state" | "takesPassword">,
): SignInStore {
  if (view.availability === "not-enabled") return "off";
  if (view.restart) return "restart";
  if (view.unanswered) return "unanswered";
  if (view.availability === "lost" || view.availability === "tampered") return "repair";
  if (needs?.state === "locked" || needs?.state === "no-keyring")
    return needs.takesPassword ? `${needs.state}-typed` : needs.state;
  if (view.setup) return view.setup;
  switch (view.availability) {
    case "available":
    case "uninitialized":
      return "ready";
    case "locked":
      return "locked";
    default:
      return "unavailable";
  }
}
