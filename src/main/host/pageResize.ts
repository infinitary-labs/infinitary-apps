import type { HostBrowserViewport } from "@core/host";
import { type ProtocolState, pageDrawn, restream } from "./pageProtocol";
import type { ProtocolSend } from "./wheelScroll";

/**
 * Give the page its new size, as `lay` lays it out, and a watched page's
 * stream with it. The stream stops before the page takes its size, so the
 * browser says the old size of every picture taken until then, and starts once
 * the page has drawn at the new one. A picture's own size tells most old pages
 * (`protocolMessage`), but not one that fills the new size: a page of the same
 * shape, or one the built-in engine cuts as its window takes the size first.
 */
export async function takeSize(
  send: ProtocolSend,
  state: ProtocolState,
  size: HostBrowserViewport,
  lay: () => Promise<unknown>,
): Promise<void> {
  const next = { width: size.width, height: size.height };
  state.size = next;
  state.sizing = next;
  if (state.watcher && !state.picture) await send("Page.stopScreencast").catch(() => undefined);
  try {
    await lay();
    if (state.watcher && !state.picture) await pageDrawn(send);
  } finally {
    // A later resize starts the stream at its own end.
    if (state.sizing === next) state.sizing = undefined;
    await restream(send, state);
  }
}
