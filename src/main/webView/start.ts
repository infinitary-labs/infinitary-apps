import { join } from "node:path";
import { settingFrom } from "@shared/envSettings";
import { WEB_VIEW_DEFAULT_PORT } from "@shared/webView";
import type { CardOverlayHost } from "../cardOverlayWindow";
import { onPush } from "../ipc";
import type { KeyReminderStore } from "../keyReminders";
import type { Shell } from "../shell";
import { startWebView, type WebView, type WebViewLocalAnswer, webViewAsked } from "./webView";

/**
 * Opens the web view when the run asks for it (docs/web-view.md). The
 * setting is `INFINITARY_WEB_VIEW`: `1` serves loopback alone; one private
 * address of this Mac (a Tailscale `100.x` address, say) serves loopback and
 * that address. Absent, nothing listens. `INFINITARY_WEB_VIEW_PORT` names a
 * port.
 */
async function begin(options: {
  shell: Shell;
  mainDir: string;
  keyReminders: KeyReminderStore;
  cardOverlay: CardOverlayHost;
}): Promise<WebView | null> {
  const setting = settingFrom(process.env, "WEB_VIEW");
  if (!webViewAsked(setting)) return null;
  const { shell, keyReminders, cardOverlay } = options;
  const none =
    (value: unknown): WebViewLocalAnswer =>
    () =>
      value;
  const local: Record<string, WebViewLocalAnswer> = {
    // What a browser tab has instead of a window of this Mac's own.
    "inf:window:state": none({ maximized: false }),
    "inf:window:control": none({ maximized: false }),
    "inf:window:presence": none({ away: false, watched: true }),
    "inf:window:idle": none({ seconds: 0 }),
    "inf:window:fence": (args, client) => {
      client.push("inf:window:fence", { token: args[0] as number });
      return { ok: true };
    },
    "inf:update:unsent": none({ ok: true }),
    "inf:keyboard:keymap": () => shell.keymap.current(),
    "inf:keyboard:reminders": () => keyReminders.current(),
    "inf:keyboard:panels": (args) => shell.keymap.setPanels(args[0] as never),
    "inf:keyboard:offer": none({ ok: true }),
    "inf:keyboard:letter-ran": none({ ok: true }),
    "inf:keyboard:record": none({ ok: true }),
    "inf:overlay:settings": () => cardOverlay.controller.current(),
    "inf:cards:take-notified": none({ cardId: null }),
    "inf:composer:take-kept": none(null),
    "inf:voice:mic-access": none({ access: "unknown" }),
    "inf:devices:this-mac": () => shell.thisMac(),
    "inf:frames:alive": none({ ok: true }),
  };
  const port = Number(settingFrom(process.env, "WEB_VIEW_PORT")) || WEB_VIEW_DEFAULT_PORT;
  const web = await startWebView({
    dispatch: (channel, args, viewer) => shell.dispatch(channel, args, viewer),
    onPush,
    local,
    rendererDir: join(options.mainDir, "../renderer"),
    setting: setting,
    port,
    log: (line) => console.info(`[infinitary] ${line}`),
  });
  // The one place the token is shown: the captain's own console.
  for (const link of web.links) console.info(`[infinitary] web view: open ${link}`);
  return web;
}

/** Off unless the run asks; a start that fails is said and the app goes on. */
export function startWebViewIfAsked(options: Parameters<typeof begin>[0]): void {
  begin(options).catch((caught) => console.warn("[infinitary] web view did not start:", caught));
}
