/**
 * A random UUID that also works where `crypto.randomUUID` does not exist
 * (docs/web-view.md, "A page that is not a secure context"). A browser only
 * defines `randomUUID` in a secure context: `https` or `localhost`. The web
 * view is opened over plain `http` at a private address such as a tailnet's
 * `100.x`, which is not one, so an unguarded call throws and stops the page.
 * `getRandomValues` is not gated, so the fallback is as strong as the call.
 */
export function randomId(): string {
  const api: Crypto | undefined = globalThis.crypto;
  if (typeof api?.randomUUID === "function") return api.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof api?.getRandomValues === "function") api.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  // The version and variant bits make it a v4 UUID, like randomUUID's.
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
