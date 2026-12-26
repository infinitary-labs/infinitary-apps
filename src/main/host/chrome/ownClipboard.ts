import type { ClipboardForms, ComputerClipboard, OwnClipboard } from "../pageProtocol";

/**
 * A copy's words reach Chrome's clipboard a moment after the page tells of
 * them, on another channel; one that brings nothing by then, such as a site
 * writing no words, moves nothing.
 */
const ARRIVE_MS = 500;
/** The longest a page has the clipboard: a paste its page stopped, on a dialog it raised, has read it by then. */
const LENT_MS = 1_000;

/**
 * The page the engine reads and writes Chrome's own clipboard through, at an
 * address of a name that exists nowhere (RFC 6761): a page may use the
 * clipboard only on https, and the engine answers this address itself.
 */
export const CLIPBOARD_SITE = "https://clipboard.invalid";

/** One command to the clipboard page, by its own session. */
export type ClipboardPageSend = <T = Record<string, unknown>>(
  method: string,
  params?: Record<string, unknown>,
) => Promise<T>;

const EMPTY: ClipboardForms = { text: "", html: "", png: "" };

/** Runs in the clipboard page: replaces all Chrome's clipboard holds. */
const PUT = `async ({ text, html, png }) => {
  const forms = { "text/plain": new Blob([text], { type: "text/plain" }) };
  if (html) forms["text/html"] = new Blob([html], { type: "text/html" });
  if (png) forms["image/png"] = new Blob([Uint8Array.from(atob(png), (each) => each.charCodeAt(0))], { type: "image/png" });
  await navigator.clipboard.write([new ClipboardItem(forms)]);
}`;

/** Runs in the clipboard page: every form Chrome's clipboard holds. */
const TAKE = `async () => {
  const held = { text: "", html: "", png: "" };
  for (const item of await navigator.clipboard.read({ unsanitized: ["text/html"] })) {
    const read = async (type) => (item.types.includes(type) ? item.getType(type) : undefined);
    held.text = (await (await read("text/plain"))?.text()) ?? "";
    held.html = (await (await read("text/html"))?.text()) ?? "";
    const png = await read("image/png");
    if (png) held.png = btoa(Array.from(new Uint8Array(await png.arrayBuffer()), (byte) => String.fromCharCode(byte)).join(""));
  }
  return held;
}`;

/**
 * The clipboard of a Chrome with no window on the desktop, which lives in
 * that Chrome alone (docs/task-browser.md, "A Chrome with its own
 * clipboard"). It stays empty but while a page pastes from it or a page's
 * copy waits to leave it, so nothing of the computer's clipboard rests where
 * a site or a crewmate could read it later, and whatever it holds after a
 * copy is that copy's.
 */
export function ownClipboard(
  computer: Pick<ComputerClipboard, "read" | "write">,
  open: () => Promise<ClipboardPageSend>,
): OwnClipboard {
  let page: Promise<ClipboardPageSend> | undefined;
  // One use at a time: every browser of this Chrome shares the clipboard.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(use: () => Promise<T>): Promise<T> => {
    const turn = last.then(use);
    last = turn.catch(() => undefined);
    return turn;
  };
  const call = async <T>(script: string, sent?: ClipboardForms): Promise<T> => {
    page ??= open();
    try {
      const answer = await (await page)<{
        result?: { value?: T };
        exceptionDetails?: { exception?: { description?: string } };
      }>("Runtime.evaluate", {
        expression: `(${script})(${sent ? JSON.stringify(sent) : ""})`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (answer.exceptionDetails) {
        throw new Error(answer.exceptionDetails.exception?.description ?? "clipboard page failed");
      }
      return answer.result?.value as T;
    } catch (error) {
      // A page that crashed or never opened is opened again at the next use.
      page = undefined;
      throw error;
    }
  };
  return {
    lend: (use) =>
      inTurn(async () => {
        await call(PUT, computer.read()).catch(() => undefined);
        await Promise.race([
          use().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, LENT_MS)),
        ]);
        await call(PUT, EMPTY).catch(() => undefined);
      }),
    collect: () =>
      inTurn(async () => {
        const until = Date.now() + ARRIVE_MS;
        for (;;) {
          const held = await call<ClipboardForms>(TAKE);
          if (held.text || held.html || held.png) {
            computer.write(held);
            await call(PUT, EMPTY);
            return;
          }
          if (Date.now() >= until) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }).catch(() => undefined),
  };
}
