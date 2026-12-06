import type { Socket } from "node:net";
import type { TailscaleCaller } from "@shared/tailscale";

/**
 * Carries Tailscale caller facts beside a raw socket forwarded from
 * `infinitary-tailscale` into the devices' TLS listener.
 *
 * This metadata is display-only ("reached over Tailscale as <name>") and is
 * never consulted by TLS verification, `admit()`, `holds()`, or `/pair`.
 */
const callers = new WeakMap<object, TailscaleCaller>();

export function tagTailscaleCaller(socket: Socket, caller: TailscaleCaller): void {
  callers.set(socket, caller);
}

/**
 * Reads caller facts from either a raw forwarded `Socket` or a `TLSSocket`
 * wrapping it (Node stores the wrapped stream on `_parent`).
 */
export function tailscaleCallerOf(socket: unknown): TailscaleCaller | undefined {
  if (!socket || typeof socket !== "object") return undefined;
  const direct = callers.get(socket);
  if (direct) return direct;
  const parent = (socket as { _parent?: unknown })._parent;
  if (parent && typeof parent === "object") {
    return callers.get(parent);
  }
  return undefined;
}
