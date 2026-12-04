import {
  WEB_VIEW_NO_LINK_WORDS,
  WEB_VIEW_REFUSED_WORDS,
  WEB_VIEW_SOCKET_PATH,
  WEB_VIEW_TOKEN_KEY,
  type WebViewReplyFrame,
  webViewReplyFrame,
} from "@shared/webView";
import type { FirstmateApi } from "@shared/windowApi";
import { type BridgeIpc, createApi } from "../../../preload/api";
import { type ClientLog, startClientLog } from "./clientLog";

/**
 * The window's API in a browser (docs/web-view.md): the preload's own
 * `createApi` over a WebSocket to the Mac that served this page, in place of
 * Electron's IPC. Every answer and push is read against the contract by the
 * same code the desktop window runs.
 */

type Handler = (event: unknown, raw: unknown) => void;

const RETRY_MS = 2000;

/** The token the address carries after `#`, which a browser sends nowhere. */
export function tokenFromAddress(hash: string): string | null {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get(WEB_VIEW_TOKEN_KEY);
  return value && value.length > 0 ? value : null;
}

function openSocket(token: string): Promise<WebSocket> {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${scheme}//${location.host}${WEB_VIEW_SOCKET_PATH}`);
    socket.onopen = () => socket.send(JSON.stringify({ kind: "hello", token }));
    socket.onmessage = (message) => {
      try {
        const frame = webViewReplyFrame.parse(JSON.parse(String(message.data)));
        if (frame.kind === "welcome") resolve(socket);
      } catch {
        // Not a frame: the next one, or the close, says more.
      }
    };
    socket.onclose = (event) =>
      reject(new Error(event.code === 4401 ? WEB_VIEW_REFUSED_WORDS : "The connection closed."));
    socket.onerror = () => reject(new Error("The connection failed."));
  });
}

/** The first connection, tried again for a few seconds: the computer may still be starting. */
async function firstSocket(token: string): Promise<WebSocket> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await openSocket(token);
    } catch (caught) {
      const refused = caught instanceof Error && caught.message.includes("token");
      if (refused || attempt >= 7) throw caught;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export async function connectWebBridge(token: string, log?: ClientLog): Promise<BridgeIpc> {
  const socket = await firstSocket(token);
  const listeners = new Map<string, Set<Handler>>();
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let next = 0;

  const follow = (open: WebSocket) => {
    open.onmessage = (message) => {
      let frame: WebViewReplyFrame;
      try {
        frame = webViewReplyFrame.parse(JSON.parse(String(message.data)));
      } catch {
        return;
      }
      if (frame.kind === "answer") {
        const waiting = pending.get(frame.id);
        if (!waiting) return;
        pending.delete(frame.id);
        if (frame.ok) waiting.resolve(frame.value);
        else waiting.reject(new Error(frame.error));
      } else if (frame.kind === "logs-wanted") {
        log?.resend();
      } else if (frame.kind === "push") {
        for (const handler of [...(listeners.get(frame.channel) ?? [])])
          handler(undefined, frame.payload);
      }
    };
    open.onclose = () => {
      for (const waiting of pending.values())
        waiting.reject(new Error("The connection to the computer closed."));
      pending.clear();
      void comeBack();
    };
  };

  // The page holds state from the old connection, and pushes were missed
  // while it was away, so a connection that returns reloads the page.
  async function comeBack(): Promise<void> {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try {
        const again = await openSocket(token);
        again.close();
        location.reload();
        return;
      } catch (caught) {
        if (caught instanceof Error && caught.message.includes("token")) return;
      }
    }
  }

  follow(socket);
  log?.attach((page, entries) => {
    if (socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ kind: "log", page, entries }));
  });
  return {
    invoke: (channel, ...args) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN)
          return reject(new Error("The connection to the computer is closed."));
        const id = next++;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ kind: "invoke", id, channel, args }));
      }),
    on: (channel, handler) => {
      const set = listeners.get(channel) ?? new Set<Handler>();
      set.add(handler);
      listeners.set(channel, set);
    },
    off: (channel, handler) => {
      listeners.get(channel)?.delete(handler);
    },
  };
}

/**
 * Gives the page its `window.infinitary` when Electron's preload did not. On
 * a page opened without the link's token it says so and stops.
 */
export async function installWebBridge(): Promise<boolean> {
  const token = tokenFromAddress(location.hash);
  const root = document.getElementById("root");
  if (!token) {
    if (root) root.textContent = WEB_VIEW_NO_LINK_WORDS;
    return false;
  }
  // Before the socket opens, so an error while the page starts is held and sent.
  const log = startClientLog(token);
  try {
    const ipc = await connectWebBridge(token, log);
    // The token has done its work; keep it out of the address bar and history.
    history.replaceState(null, "", location.pathname);
    const api: FirstmateApi = createApi(ipc, {
      pathForFile: () => {
        throw new Error("A browser does not know a file's place on the computer.");
      },
    });
    Object.defineProperty(window, "infinitary", { value: api, configurable: false });
    Object.defineProperty(window, "firstmate", { value: api, configurable: false });
    return true;
  } catch (caught) {
    if (root)
      // i18n-exempt: shown before the window's own code, and so its catalog, has loaded; a browser page with no link or no connection
      root.textContent = caught instanceof Error ? caught.message : "The connection failed.";
    return false;
  }
}
