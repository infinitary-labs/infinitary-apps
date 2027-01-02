import { connect as connectTcp, isIP, type Socket } from "node:net";
import { checkServerIdentity, connect as connectTls, type TLSSocket } from "node:tls";

/**
 * Whether a model's address can be reached, asked with a connection and
 * nothing else (docs/inbox.md, "The honest retry"): a secure one is made to
 * the address the model's requests go to, by the proxy they go through, and
 * closed at once. No request is sent, so no sign-in leaves and no model reads
 * anything.
 */

/** How long a connection has to be made. */
const REACH_TIMEOUT_MS = 10_000;

/** Where a model's requests go, and the environment whose proxy they take; none goes direct. */
export type ModelAddress = { url: string; proxyEnv?: Readonly<Record<string, string | undefined>> };

/** The proxy `url` is asked through by `env`, as the clients read it; undefined goes direct. */
export function proxyFor(url: URL, env: ModelAddress["proxyEnv"]): URL | undefined {
  if (!env) return undefined;
  const set = (...names: string[]) => names.map((name) => env[name]?.trim()).find(Boolean);
  const named =
    (url.protocol === "https:" ? set("https_proxy", "HTTPS_PROXY") : undefined) ??
    set("http_proxy", "HTTP_PROXY");
  if (!named || goesDirect(url, set("no_proxy", "NO_PROXY") ?? "")) return undefined;
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `http://${named}`;
  return URL.canParse(address) ? new URL(address) : undefined;
}

function goesDirect(url: URL, list: string): boolean {
  const host = hostOf(url).toLowerCase();
  return list
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .some((entry) => {
      if (entry === "*") return true;
      const port = /^(.*[^:]):(\d+)$/.exec(entry);
      if (port && port[2] !== String(portOf(url))) return false;
      const name = (port?.[1] ?? entry).replace(/^\[|\]$/g, "").replace(/^\*/, "");
      return name.startsWith(".") ? host.endsWith(name) || host === name.slice(1) : host === name;
    });
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");
const portOf = (url: URL) => Number(url.port) || (url.protocol === "https:" ? 443 : 80);

/**
 * Reached is a connection made by a server that names itself as the address:
 * a certificate this computer does not trust is still the provider, or the
 * company's own proxy, answering, while one for another name is a network
 * that answers for everything, such as a hotel's sign-in page.
 */
export async function reachesModel(
  { url: address, proxyEnv }: ModelAddress,
  timeoutMs = REACH_TIMEOUT_MS,
): Promise<boolean> {
  const url = new URL(address);
  // Only the last is closed here, which closes those it runs over: one closed
  // under a secure connection ends the whole process in Node's own code.
  let outermost: Socket | undefined;
  const kept = <S extends Socket>(socket: S): S => {
    outermost = socket;
    // One closed here may still fail after its answer is known.
    socket.on("error", () => {});
    return socket;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      connects(url, proxyFor(url, proxyEnv), kept),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    outermost?.destroy();
  }
}

async function connects(
  url: URL,
  proxy: URL | undefined,
  kept: <S extends Socket>(socket: S) => S,
): Promise<boolean> {
  const through = proxy ?? url;
  const first = kept(connectTcp({ host: hostOf(through), port: portOf(through) }));
  await once(first, "connect");
  let socket: Socket = first;
  if (proxy?.protocol === "https:") socket = await secured(proxy, socket, kept);
  // A plain address's proxy is asked for the page itself, so reaching it is all there is to ask.
  if (url.protocol !== "https:") return true;
  if (proxy) await tunnel(socket, url, proxy);
  const secure = await secured(url, socket, kept);
  return checkServerIdentity(hostOf(url), secure.getPeerCertificate()) === undefined;
}

async function secured(
  url: URL,
  socket: Socket,
  kept: <S extends Socket>(socket: S) => S,
): Promise<TLSSocket> {
  const host = hostOf(url);
  const secure = kept(
    connectTls({
      socket,
      // Nothing is sent over it, and whose certificate it is, is read after (`connects`).
      rejectUnauthorized: false,
      ...(isIP(host) ? {} : { servername: host }),
    }),
  );
  await once(secure, "secureConnect");
  return secure;
}

/** Asks the proxy for a connection to `url`'s host, and throws unless it makes one. */
async function tunnel(socket: Socket, url: URL, proxy: URL): Promise<void> {
  const to = `${url.hostname}:${portOf(url)}`;
  const login = [proxy.username, proxy.password].map(decodeURIComponent);
  const auth = login[0]
    ? // i18n-exempt: an HTTP header, never shown
      `Proxy-Authorization: Basic ${Buffer.from(login.join(":")).toString("base64")}\r\n`
    : "";
  // i18n-exempt: an HTTP request, never shown
  socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n${auth}\r\n`);
  const status = await new Promise<string>((resolve, reject) => {
    let head = "";
    const read = (piece: Buffer) => {
      head += piece.toString("latin1");
      if (!head.includes("\r\n\r\n") && head.length < 16_384) return;
      socket.off("data", read);
      resolve(head);
    };
    socket.on("data", read);
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("closed")));
  });
  if (!/^HTTP\/1\.\d 2\d\d\b/.test(status)) throw new Error("no tunnel");
}

function once(socket: Socket, event: "connect" | "secureConnect"): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once(event, () => resolve());
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("closed")));
  });
}
