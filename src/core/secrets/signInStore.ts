import type { SignInStore } from "@shared/integrations";
import type { SecretsView } from "@shared/secrets";

/**
 * Whether Secrets can keep a new sign-in now, or the one thing in the way
 * (docs/integrations.md, "From a phone"). Storage that was never set up is
 * ready where its store is: keeping the first key sets it up.
 */
export function signInStoreOf(
  view: Pick<SecretsView, "availability" | "setup" | "restart" | "unanswered">,
): SignInStore {
  if (view.availability === "not-enabled") return "off";
  if (view.restart) return "restart";
  if (view.unanswered) return "unanswered";
  if (view.availability === "lost" || view.availability === "tampered") return "repair";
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
