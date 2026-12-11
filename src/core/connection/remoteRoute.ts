import type { RemoteRoute } from "@shared/remoteAccess";
import { isTailscaleSocket } from "../tailscale/callerTag";
import { isLoopback } from "./addresses";

/**
 * How a socket reached this computer, for the organization's policy
 * (`allowListAdmits`, src/shared/remoteAccess.ts): through the built-in
 * Tailscale's forward, which arrives on loopback yet comes from another
 * device, from this computer's own loopback, or over a network address.
 */
export function socketRoute(socket: unknown): RemoteRoute {
  if (isTailscaleSocket(socket)) return "tailscale";
  const at = (socket as { remoteAddress?: unknown } | null)?.remoteAddress;
  return typeof at === "string" && isLoopback(at) ? "loopback" : "network";
}
