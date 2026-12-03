import { writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostIsOurs, startWebView, type WebView, webViewAddress, webViewAsked } from "./webView";

const open: WebView[] = [];
afterEach(async () => {
  for (const web of open.splice(0)) await web.close();
});

async function serve(local: Parameters<typeof startWebView>[0]["local"] = {}) {
  const dir = scratchDir("web-view-");
  writeFileSync(join(dir, "index.html"), "<p>page</p>");
  const pushes = new Set<(c: never, p: unknown) => void>();
  const dispatched: unknown[][] = [];
  const web = await startWebView({
    dispatch: async (channel, args) => {
      dispatched.push([channel, args]);
      return { echoed: channel };
    },
    onPush: (listener) => {
      pushes.add(listener as never);
      return () => pushes.delete(listener as never);
    },
    local,
    rendererDir: dir,
    setting: "1",
    port: 0,
    token: "secret-token",
  });
  open.push(web);
  return {
    web,
    dir,
    dispatched,
    push: (c: string, p: unknown) => {
      for (const l of pushes) l(c as never, p);
    },
  };
}

function connect(web: WebView, headers: Record<string, string> = {}) {
  const host = web.addresses[0] as string;
  return new WebSocket(`ws://${host}/web-view/socket`, {
    headers: { origin: `http://${host}`, ...headers },
  });
}

function frames(ws: WebSocket): Promise<unknown[]> {
  return new Promise((resolve) => {
    const seen: unknown[] = [];
    ws.on("message", (raw) => seen.push(JSON.parse(raw.toString())));
    ws.on("close", () => resolve(seen));
  });
}

const opened = (ws: WebSocket) =>
  new Promise<void>((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("unexpected-response", (_r, res) => reject(new Error(String(res.statusCode))));
    ws.on("error", reject);
  });
const next = (ws: WebSocket) =>
  new Promise<Record<string, unknown>>((resolve) =>
    ws.once("message", (raw) => resolve(JSON.parse(raw.toString()))),
  );

describe("the settings", () => {
  it("reads the setting", () => {
    expect(webViewAsked(undefined)).toBe(false);
    expect(webViewAsked("0")).toBe(false);
    expect(webViewAsked("1")).toBe(true);
    expect(webViewAddress("1")).toBeUndefined();
    expect(webViewAddress("100.64.1.2")).toBe("100.64.1.2");
  });
  it("knows the hosts it answers to", () => {
    for (const ok of ["127.0.0.1:47624", "localhost", "[::1]:1", "mac", "mac.tail1234.ts.net"])
      expect(hostIsOurs(ok), ok).toBe(true);
    for (const bad of [undefined, "evil.example.com", "a.b.c"])
      expect(hostIsOurs(bad), String(bad)).toBe(false);
  });
});

describe("the page", () => {
  it("serves the bundle and nothing outside it", async () => {
    const { web } = await serve();
    const host = web.addresses[0];
    expect((await fetch(`http://${host}/`)).status).toBe(200);
    expect(await (await fetch(`http://${host}/index.html`)).text()).toContain("page");
    expect((await fetch(`http://${host}/..%2f..%2fetc/passwd`)).status).toBe(404);
    expect((await fetch(`http://${host}/missing.js`)).status).toBe(404);
    expect((await fetch(`http://${host}/`, { method: "POST" })).status).toBe(405);
  });
  it("refuses another site's name for this Mac", async () => {
    const { web } = await serve();
    const [address, port] = (web.addresses[0] as string).split(":");
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(
        { host: address, port: Number(port), path: "/", headers: { host: "evil.example.com" } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(status).toBe(421);
  });
});

describe("the socket", () => {
  it("answers a request after the right token and no earlier", async () => {
    const { web, dispatched } = await serve();
    const ws = connect(web);
    await opened(ws);
    ws.send(JSON.stringify({ kind: "hello", token: "secret-token" }));
    expect(await next(ws)).toEqual({ kind: "welcome" });
    ws.send(JSON.stringify({ kind: "invoke", id: 1, channel: "inf:app:healthcheck", args: [] }));
    expect(await next(ws)).toEqual({
      kind: "answer",
      id: 1,
      ok: true,
      value: { echoed: "inf:app:healthcheck" },
    });
    expect(dispatched).toHaveLength(1);
    ws.close();
  });
  it("closes on a wrong token, and on a request before hello", async () => {
    const { web, dispatched } = await serve();
    const wrong = connect(web);
    await opened(wrong);
    const seenWrong = frames(wrong);
    wrong.send(JSON.stringify({ kind: "hello", token: "nope" }));
    expect(await seenWrong).toEqual([]);
    const early = connect(web);
    await opened(early);
    const seenEarly = frames(early);
    early.send(JSON.stringify({ kind: "invoke", id: 1, channel: "inf:app:healthcheck", args: [] }));
    expect(await seenEarly).toEqual([]);
    expect(dispatched).toHaveLength(0);
  });
  it("refuses a page from another origin", async () => {
    const { web } = await serve();
    const ws = connect(web, { origin: "http://evil.example.com" });
    await expect(opened(ws)).rejects.toThrow("403");
  });
  it("refuses channels that are the desktop window's or the program's, and answers the local ones", async () => {
    const { web, dispatched } = await serve({ "inf:window:state": () => ({ maximized: false }) });
    const ws = connect(web);
    await opened(ws);
    ws.send(JSON.stringify({ kind: "hello", token: "secret-token" }));
    await next(ws);
    for (const [id, channel] of [
      [1, "inf:app:quit"],
      [2, "inf:devices:link-at"],
      [3, "inf:not:a:channel"],
    ] as const) {
      ws.send(JSON.stringify({ kind: "invoke", id, channel, args: [] }));
      const reply = await next(ws);
      expect(reply).toMatchObject({ id, ok: false });
    }
    ws.send(JSON.stringify({ kind: "invoke", id: 4, channel: "inf:window:state", args: [] }));
    expect(await next(ws)).toEqual({
      kind: "answer",
      id: 4,
      ok: true,
      value: { maximized: false },
    });
    expect(dispatched).toHaveLength(0);
    ws.close();
  });
  it("sends the window's pushes to welcomed pages", async () => {
    const { web, push } = await serve();
    const ws = connect(web);
    await opened(ws);
    ws.send(JSON.stringify({ kind: "hello", token: "secret-token" }));
    await next(ws);
    const heard = next(ws);
    push("inf:tasks", { rows: [] });
    expect(await heard).toEqual({ kind: "push", channel: "inf:tasks", payload: { rows: [] } });
    ws.close();
  });
});

it("listens on loopback only unless an address is named", async () => {
  const { web } = await serve();
  expect(web.addresses).toHaveLength(1);
  expect(web.addresses[0]).toMatch(/^127\.0\.0\.1:\d+$/);
  const port = Number(web.addresses[0]?.split(":")[1]);
  expect(port).toBeGreaterThan(0);
});
