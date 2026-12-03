import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { type AddressInfo, isIP } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import type { Duplex } from "node:stream";
import type { BrowserViewer } from "@core/browser/browserViews";
import { listenAddresses } from "@core/connection/addresses";
import {
  CORE_INVOKE_CHANNELS,
  type CoreInvokeChannel,
  PROGRAM_ONLY_CHANNELS,
  type PushChannel,
} from "@shared/ipc";
import {
  WEB_VIEW_SOCKET_PATH,
  WEB_VIEW_TOKEN_KEY,
  type WebViewReplyFrame,
  webViewRequestFrame,
} from "@shared/webView";
import { type RawData, WebSocket, WebSocketServer } from "ws";

/**
 * The web view (docs/web-view.md): this Mac serves the window's own page over
 * HTTP and answers its requests over one WebSocket, so a browser on this
 * computer, or on another device on the same private network, draws
 * Infinitary with this Mac doing the work.
 *
 * It sits on the same seam the desktop window does: `dispatch` in (the
 * shell's, which validates every request against the contract) and the
 * window's pushes out. It names no channel of the core.
 *
 * Who gets in: it listens on loopback unless the run names one private
 * address of this Mac (`listenAddresses`, never a wildcard), and every
 * socket must open with the run's token, a hello in its first ten seconds.
 * The page itself is the same public bundle the app ships, so it is served
 * to anyone who can reach the port; nothing it shows comes from it.
 */

const HELLO_MS = 10_000;
const MAX_CLIENTS = 8;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

// i18n-exempt: content types, not shown
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".map": "application/json",
};

/** What a request that only this computer's own window can answer is told. */
const NOT_IN_A_BROWSER =
  // i18n-exempt: an answer's error on the wire, logged by the page
  "This is not available in the web view. Use Infinitary on the computer that serves it.";

export type WebViewClient = {
  /** Sends one push to this page alone. */
  push(channel: PushChannel, payload: unknown): void;
};

/** A request only the desktop window answers, answered here for a page. */
export type WebViewLocalAnswer = (
  args: unknown[],
  client: WebViewClient,
) => unknown | Promise<unknown>;

export type WebViewOptions = {
  /** The shell's dispatch: validates the request against the contract and answers it. */
  dispatch: (
    channel: CoreInvokeChannel,
    args: unknown[],
    viewer: BrowserViewer,
  ) => Promise<unknown>;
  /** Hears every push the desktop window hears; returns how to stop. */
  onPush: (listener: (channel: PushChannel, payload: unknown) => void) => () => void;
  /** Requests that are the window's own, which a page answers with what a browser can honestly say. */
  local: Partial<Record<string, WebViewLocalAnswer>>;
  /** The built renderer folder (the folder holding `index.html`). */
  rendererDir: string;
  /** Names the setting: `1`, `true` or `loopback` for loopback, or one private address of this Mac. */
  setting: string;
  port: number;
  /** A test hands its own token; a run makes a fresh one. */
  token?: string;
  log?: (line: string) => void;
};

export type WebView = {
  /** Where it listens, as `host:port`. */
  addresses: string[];
  /** The addresses a person opens, token included. */
  links: string[];
  token: string;
  close(): Promise<void>;
};

/** The address a setting names, or an error saying why not. `undefined` is loopback. */
export function webViewAddress(setting: string): string | undefined {
  const word = setting.trim().toLowerCase();
  if (word === "" || word === "1" || word === "true" || word === "on" || word === "loopback")
    return undefined;
  return setting.trim();
}

/** Whether a setting asks for the web view at all. */
export function webViewAsked(setting: string | undefined): setting is string {
  if (setting === undefined) return false;
  const word = setting.trim().toLowerCase();
  return word !== "" && word !== "0" && word !== "false" && word !== "off" && word !== "no";
}

/**
 * Whether a `Host` header names a place a person could have typed for this
 * Mac: an address, `localhost`, a one-label name on the private network, or a
 * `.ts.net` name. Any other name is a page trying to reach this port through
 * a name of its own (DNS rebinding).
 */
export function hostIsOurs(header: string | undefined): boolean {
  if (!header) return false;
  let host: string;
  try {
    host = new URL(`http://${header}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (isIP(host) !== 0) return true;
  if (host === "localhost") return true;
  if (!host.includes(".")) return true;
  return host.endsWith(".ts.net");
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Whether a presented token is the run's, in time that does not depend on how much of it matched. */
export function tokenMatches(presented: string, expected: string): boolean {
  return timingSafeEqual(digest(presented), digest(expected));
}

export async function startWebView(options: WebViewOptions): Promise<WebView> {
  const log = options.log ?? (() => {});
  const token = options.token ?? randomBytes(24).toString("base64url");
  const chosen = webViewAddress(options.setting);
  // Loopback, plus the one private address when the run names it.
  const addresses = listenAddresses(chosen);
  const root = normalize(options.rendererDir);
  const reaches = new Set<string>(
    CORE_INVOKE_CHANNELS.filter((c) => !PROGRAM_ONLY_CHANNELS.has(c)),
  );
  const clients = new Set<WebSocket>();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  const stopPushes = options.onPush((channel, payload) => {
    for (const socket of clients) send(socket, { kind: "push", channel, payload });
  });

  const servers: Server[] = [];
  const bound: string[] = [];
  for (const address of addresses) {
    const server = createServer((request, response) => {
      void serve(request, response);
    });
    server.on("upgrade", (request, socket, head) => upgrade(request, socket, head));
    server.requestTimeout = 30_000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: address, port: options.port }, () => {
        server.off("error", reject);
        resolve();
      });
    }).catch(async (caught) => {
      stopPushes();
      await Promise.all(servers.map(close));
      throw caught;
    });
    servers.push(server);
    bound.push(`${address}:${(server.address() as AddressInfo).port}`);
  }

  async function serve(
    request: IncomingMessage,
    response: import("node:http").ServerResponse,
  ): Promise<void> {
    const plain = (code: number, body: string) => {
      response.writeHead(code, {
        // i18n-exempt: a content type, not shown
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(body);
    };
    // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
    if (!hostIsOurs(request.headers.host)) return plain(421, "Unrecognized host.");
    // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
    if (request.method !== "GET" && request.method !== "HEAD") return plain(405, "GET only.");
    let pathname: string;
    try {
      pathname = decodeURIComponent(
        new URL(request.url ?? "/", "http://web-view.invalid").pathname,
      );
    } catch {
      // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
      return plain(400, "Bad address.");
    }
    // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
    if (pathname === WEB_VIEW_SOCKET_PATH) return plain(426, "Open this as a WebSocket.");
    // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
    if (pathname.includes("\0")) return plain(400, "Bad address.");
    const wanted = pathname === "/" ? "/index.html" : pathname;
    const file = normalize(join(root, wanted));
    // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
    if (file !== root && !file.startsWith(root + sep)) return plain(404, "Not found.");
    try {
      const info = await stat(file);
      // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
      if (!info.isFile()) return plain(404, "Not found.");
      response.writeHead(200, {
        "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": info.size,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
      });
      if (request.method === "HEAD") return void response.end();
      createReadStream(file)
        .on("error", () => response.destroy())
        .pipe(response);
    } catch {
      // i18n-exempt: an HTTP body a browser's address bar gets, not the app's own window
      plain(404, "Not found.");
    }
  }

  function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (line: string) => {
      // i18n-exempt: an HTTP status line a browser reads, not shown by the app
      socket.write(`HTTP/1.1 ${line}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (!hostIsOurs(request.headers.host)) {
      // i18n-exempt: an HTTP status line a browser reads, not shown by the app
      refuse("421 Misdirected Request");
      return;
    }
    const path = new URL(request.url ?? "/", "http://web-view.invalid").pathname;
    if (path !== WEB_VIEW_SOCKET_PATH) {
      // i18n-exempt: an HTTP status line a browser reads, not shown by the app
      refuse("404 Not Found");
      return;
    }
    // A page of another site is told apart by its Origin: only the page this
    // door served, at the address it was reached by, may open the socket.
    const origin = request.headers.origin;
    if (origin !== `http://${request.headers.host}`) {
      // i18n-exempt: an HTTP status line a browser reads, not shown by the app
      refuse("403 Forbidden");
      return;
    }
    if (clients.size >= MAX_CLIENTS) {
      // i18n-exempt: an HTTP status line a browser reads, not shown by the app
      refuse("503 Service Unavailable");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => admit(ws));
  }

  function send(ws: WebSocket, frame: WebViewReplyFrame): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(frame));
    } catch (caught) {
      log(
        // i18n-exempt: a log line
        `web view: a frame could not be sent: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
  }

  function admit(ws: WebSocket): void {
    let welcomed = false;
    let gone: (() => void)[] = [];
    const client: WebViewClient = {
      push: (channel, payload) => send(ws, { kind: "push", channel, payload }),
    };
    const viewer: BrowserViewer = {
      show: (frame) => client.push("inf:browser:frame", frame),
      onGone: (listener) => gone.push(listener),
    };
    // i18n-exempt: a close reason on the wire, read by the page's code
    const hello = setTimeout(() => ws.close(4401, "No hello."), HELLO_MS);

    ws.on("message", (raw: RawData, isBinary: boolean) => {
      // i18n-exempt: a close reason on the wire, read by the page's code
      if (isBinary) return void ws.close(4400, "Text frames only.");
      let frame: ReturnType<typeof webViewRequestFrame.safeParse>;
      try {
        frame = webViewRequestFrame.safeParse(JSON.parse(raw.toString()));
      } catch {
        // i18n-exempt: a close reason on the wire, read by the page's code
        return void ws.close(4400, "Not JSON.");
      }
      // i18n-exempt: a close reason on the wire, read by the page's code
      if (!frame.success) return void ws.close(4400, "Not a frame.");
      const asked = frame.data;
      if (asked.kind === "hello") {
        if (welcomed) return;
        // i18n-exempt: a close reason on the wire, read by the page's code
        if (!tokenMatches(asked.token, token)) return void ws.close(4401, "Wrong token.");
        welcomed = true;
        clearTimeout(hello);
        clients.add(ws);
        return send(ws, { kind: "welcome" });
      }
      // i18n-exempt: a close reason on the wire, read by the page's code
      if (!welcomed) return void ws.close(4401, "Hello first.");
      void answer(asked.id, asked.channel, asked.args);
    });

    async function answer(id: number, channel: string, args: unknown[]): Promise<void> {
      try {
        const local = options.local[channel];
        let value: unknown;
        if (local) value = await local(args, client);
        else if (reaches.has(channel))
          value = await options.dispatch(channel as CoreInvokeChannel, args, viewer);
        else throw new Error(NOT_IN_A_BROWSER);
        send(ws, { kind: "answer", id, ok: true, value: value === undefined ? null : value });
      } catch (caught) {
        send(ws, {
          kind: "answer",
          id,
          ok: false,
          error: caught instanceof Error ? caught.message : String(caught),
        });
      }
    }

    ws.on("close", () => {
      clearTimeout(hello);
      clients.delete(ws);
      const heard = gone;
      gone = [];
      for (const listener of heard) listener();
    });
    ws.on("error", () => ws.terminate());
  }

  const links = bound.map((where) => `http://${where}/#${WEB_VIEW_TOKEN_KEY}=${token}`);
  // i18n-exempt: a log line
  log(`web view: listening at ${bound.join(", ")}`);
  return {
    addresses: bound,
    links,
    token,
    async close() {
      stopPushes();
      for (const ws of clients) ws.terminate();
      await Promise.all(servers.map(close));
    },
  };
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
