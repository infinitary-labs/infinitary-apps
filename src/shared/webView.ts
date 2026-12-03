import { z } from "zod";

/**
 * The web view's wire (docs/web-view.md): the window's own requests and
 * pushes, as JSON frames over one WebSocket, between a browser page and the
 * Mac that serves it. The frames carry the contract's channels and payloads
 * untouched; the page validates every answer and push against the contract
 * exactly as the desktop window does (`src/preload/api.ts`).
 */

/** Where the page opens its WebSocket. */
export const WEB_VIEW_SOCKET_PATH = "/web-view/socket";

/** The port the web view listens on unless a run names another. */
export const WEB_VIEW_DEFAULT_PORT = 47624;

/** What a page may send. The first frame must be the hello. */
export const webViewRequestFrame = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("hello"), token: z.string().min(1).max(256) }),
  z.object({
    kind: z.literal("invoke"),
    id: z.number().int().nonnegative(),
    channel: z.string().min(1).max(200),
    args: z.array(z.unknown()).max(32),
  }),
]);
export type WebViewRequestFrame = z.infer<typeof webViewRequestFrame>;

/** What the Mac sends a page. */
export const webViewReplyFrame = z.union([
  z.object({ kind: z.literal("welcome") }),
  z.object({
    kind: z.literal("answer"),
    id: z.number().int(),
    ok: z.literal(true),
    value: z.unknown(),
  }),
  z.object({
    kind: z.literal("answer"),
    id: z.number().int(),
    ok: z.literal(false),
    error: z.string(),
  }),
  z.object({ kind: z.literal("push"), channel: z.string(), payload: z.unknown() }),
]);
export type WebViewReplyFrame = z.infer<typeof webViewReplyFrame>;

/** Where a page reads the token: the address's fragment, which a browser never sends anywhere. */
export const WEB_VIEW_TOKEN_KEY = "token";

/**
 * What a browser page says before the window's own code, and so its catalog,
 * has loaded: it has no link to the token, or the token was refused.
 */
// i18n-exempt: shown before the catalog has loaded
export const WEB_VIEW_NO_LINK_WORDS =
  "Open the link Infinitary printed on the computer that serves this page; it carries the token.";
// i18n-exempt: shown before the catalog has loaded
export const WEB_VIEW_REFUSED_WORDS = "The link's token was refused.";
