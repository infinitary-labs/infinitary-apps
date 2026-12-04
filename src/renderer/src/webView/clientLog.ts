import {
  redactLogText,
  WEB_VIEW_LOG_BATCH,
  WEB_VIEW_LOG_TEXT_MAX,
  type WebViewLogEntry,
} from "@shared/webView";

/**
 * What the page tells the host (docs/web-view.md, "What the page tells the
 * host"): the console's errors and warnings, uncaught errors and unhandled
 * promise rejections, so a problem in a browser the person cannot copy from
 * shows in the host's log. Each line is cut to a size and has anything
 * token-like replaced before it leaves; at most a few lines go out per
 * second; the page keeps its last lines so the host can ask for them again.
 */

const KEEP = 100;
/** Lines sent per second, on average; a burst of this many goes out at once. */
const PER_SECOND = 5;
const BURST = 20;

/** One value a console call was given, as the words a person would read. */
export function describeValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (value === undefined) return "undefined";
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

/** A short id for this load of the page, told apart in the host's log. */
function pageId(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto?.getRandomValues === "function") crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type ClientLog = {
  page: string;
  /** Starts sending: everything held so far, then each new line. */
  attach(send: (page: string, entries: WebViewLogEntry[]) => void): void;
  /** Sends every line still held again; the host drops those it has. */
  resend(): void;
  /** Records one line as if the console had said it. */
  add(level: WebViewLogEntry["level"], text: string): void;
  stop(): void;
};

type Target = Pick<Window, "addEventListener" | "removeEventListener">;

export function startClientLog(
  token: string,
  options: { target?: Target; console?: Console; now?: () => number } = {},
): ClientLog {
  const target: Target = options.target ?? window;
  const con = options.console ?? console;
  const now = options.now ?? Date.now;
  const page = pageId();
  const held: WebViewLogEntry[] = [];
  let seq = 0;
  let sender: ((page: string, entries: WebViewLogEntry[]) => void) | null = null;
  let queued: WebViewLogEntry[] = [];
  let tokens = BURST;
  let refilled = now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const refill = () => {
    const at = now();
    tokens = Math.min(BURST, tokens + ((at - refilled) / 1000) * PER_SECOND);
    refilled = at;
  };
  const flush = () => {
    timer = undefined;
    if (!sender) return;
    refill();
    while (queued.length > 0 && tokens >= 1) {
      const take = Math.min(WEB_VIEW_LOG_BATCH, queued.length, Math.floor(tokens));
      tokens -= take;
      try {
        sender(page, queued.splice(0, take));
      } catch {
        // Reporting must never break the page it observes.
      }
    }
    if (queued.length > 0) timer = setTimeout(flush, 1000 / PER_SECOND);
  };
  const add = (level: WebViewLogEntry["level"], raw: string) => {
    const text = redactLogText(raw, token).slice(0, WEB_VIEW_LOG_TEXT_MAX);
    const entry: WebViewLogEntry = { seq: ++seq, at: now(), level, text };
    held.push(entry);
    if (held.length > KEEP) held.shift();
    // Lines wait for the connection, and for a turn when too many come at once.
    queued.push(entry);
    if (queued.length > KEEP) queued.shift();
    if (sender && timer === undefined) timer = setTimeout(flush, 0);
  };

  const original = { error: con.error, warn: con.warn };
  for (const level of ["error", "warn"] as const) {
    con[level] = (...args: unknown[]) => {
      try {
        add(level, args.map(describeValue).join(" "));
      } catch {
        // Reporting must never break the page it observes.
      }
      original[level].apply(con, args);
    };
  }
  const onError = (event: Event) => {
    const e = event as ErrorEvent;
    const where = e.filename
      ? ` (${e.filename.replace(/[?#].*$/, "")}:${e.lineno}:${e.colno})`
      : "";
    const detail = e.error instanceof Error && e.error.stack ? `\n${e.error.stack}` : "";
    add("uncaught", `${e.message || "Error"}${where}${detail}`);
  };
  const onRejection = (event: Event) => {
    add("rejection", describeValue((event as PromiseRejectionEvent).reason));
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);

  return {
    page,
    add,
    attach(send) {
      sender = send;
      if (queued.length > 0) timer = setTimeout(flush, 0);
    },
    resend() {
      queued = [...held];
      if (timer === undefined) timer = setTimeout(flush, 0);
    },
    stop() {
      con.error = original.error;
      con.warn = original.warn;
      target.removeEventListener("error", onError);
      target.removeEventListener("unhandledrejection", onRejection);
      if (timer !== undefined) clearTimeout(timer);
      sender = null;
    },
  };
}
