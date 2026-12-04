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

/** How many console lines one `log` frame may carry. */
export const WEB_VIEW_LOG_BATCH = 20;
/** The most characters one logged line keeps; the page cuts and the host cuts again. */
export const WEB_VIEW_LOG_TEXT_MAX = 2000;

/**
 * One console or error line a page reports (docs/web-view.md, "What the page
 * tells the host"). `seq` counts the page's lines from 1 so a line sent
 * twice, live and again when the host asks, is kept once.
 */
export const webViewLogEntry = z.object({
  seq: z.number().int().positive(),
  at: z.number().int().nonnegative(),
  level: z.enum(["error", "warn", "uncaught", "rejection", "info"]),
  text: z.string().max(WEB_VIEW_LOG_TEXT_MAX * 2),
});
export type WebViewLogEntry = z.infer<typeof webViewLogEntry>;

/** What a page may send. The first frame must be the hello. */
export const webViewRequestFrame = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("hello"), token: z.string().min(1).max(256) }),
  z.object({
    kind: z.literal("log"),
    page: z.string().min(1).max(64),
    entries: z.array(webViewLogEntry).min(1).max(WEB_VIEW_LOG_BATCH),
  }),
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
  /** The host asks the page to send again the lines it still holds. */
  z.object({ kind: z.literal("logs-wanted") }),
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

/** Where the host's recent client lines are read, with the run's token as a bearer. */
export const WEB_VIEW_LOGS_PATH = "/web-view/client-logs";

/**
 * Words that look like a secret, replaced before a line leaves the page and
 * again before the host keeps it: the run's own token wherever it appears,
 * `token=`/`key=`/`secret=`-style values, bearer words, and any long run of
 * the characters a token is made of.
 */
export function redactLogText(text: string, token?: string): string {
  let out = text;
  if (token && token.length >= 8) out = out.split(token).join("[redacted]");
  return out
    .replace(
      /\b(token|access_token|api[_-]?key|apikey|secret|password|passwd|auth|authorization|bearer|sig|signature)(["']?\s*[:=]\s*["']?)(?!\[redacted\])(?:Bearer\s+)?[^\s"'&,;)}\]]+/gi,
      "$1$2[redacted]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]");
}
