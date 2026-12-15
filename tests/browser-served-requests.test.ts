import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type BrowserContext, chromium } from "@playwright/test";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { chromiumLaunchOptions } from "./helpers/browserChromiumTemp";
import { serveRequestsFromNode } from "./helpers/browserServedRequests";

/**
 * The browser project's page imports its modules from Vitest's browser
 * server without Chromium's own network (tests/helpers/browserServedRequests.ts),
 * so a host address change, which fails the requests Chromium has queued,
 * cannot fail an import. A context set offline stands in for that change: it
 * fails every request Chromium sends itself, and an unserved page reports the
 * same error a test file did when an address changed mid-load.
 */

const ANSWER_MODULES = ["export const answer = 42;\n", "export const answer = 43;\n"];

let server: Server;

let origin: string;

let version: number;

/** The status the server gave each request for the module that named an entity tag. */
let conditionalAnswers: number[];

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === "/dropped.js") {
      request.socket.destroy();
      return;
    }
    if (request.url !== "/answer.js") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>page</title>");
      return;
    }
    const etag = `"${version}"`;
    const asked = request.headers["if-none-match"];
    const status = asked === etag ? 304 : 200;
    if (asked !== undefined) conditionalAnswers.push(status);
    response.writeHead(status, { "content-type": "text/javascript", etag });
    response.end(status === 200 ? ANSWER_MODULES[version] : undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // A server listening on a TCP port names its address as an object; only a pipe's is a string.
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  version = 0;
  conditionalAnswers = [];
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

interface ImportOptions {
  /** Takes Chromium's own network offline once the page has loaded. */
  offline?: boolean;
  path?: string;
}

/** The module at `path` as a new page in `context` imports it, or the import's error. */
async function importAnswer(
  context: BrowserContext,
  { offline = false, path = "/answer.js" }: ImportOptions = {},
): Promise<string> {
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  await context.setOffline(offline);
  // Source text, because Vitest rewrites an `import()` in a function this file passes.
  return page.evaluate<string>(
    `import(${JSON.stringify(`${origin}${path}`)}).then((module) => "answer " + module.answer, (error) => error.message)`,
  );
}

test("a served page imports a module while Chromium's own network is offline, where an unserved page fails", async () => {
  const browser = await chromium.launch(chromiumLaunchOptions({}));
  try {
    const unserved = await browser.newContext();
    expect(await importAnswer(unserved, { offline: true })).toBe(
      `Failed to fetch dynamically imported module: ${origin}/answer.js`,
    );

    const served = await browser.newContext();
    await serveRequestsFromNode(served, origin);
    expect(await importAnswer(served, { offline: true })).toBe("answer 42");
  } finally {
    await browser.close();
  }
});

test("a served page gets the server's current answer: its kept body while unchanged, the new body once it changes", async () => {
  const browser = await chromium.launch(chromiumLaunchOptions({}));
  try {
    const served = await browser.newContext();
    await serveRequestsFromNode(served, origin);
    expect(await importAnswer(served)).toBe("answer 42");
    expect(await importAnswer(served)).toBe("answer 42");
    expect(conditionalAnswers).toEqual([304]);

    version = 1;
    expect(await importAnswer(served)).toBe("answer 43");
    expect(conditionalAnswers).toEqual([304, 200]);
  } finally {
    await browser.close();
  }
});

test("a request Node cannot get fails in the page as on Chromium's own network, with its cause in the run's log and nothing left to reject", async () => {
  const browser = await chromium.launch(chromiumLaunchOptions({}));
  const rejections: unknown[] = [];
  const noteRejection = (reason: unknown) => rejections.push(reason);
  process.on("unhandledRejection", noteRejection);
  const log = vi.spyOn(process.stderr, "write");
  try {
    const served = await browser.newContext();
    await serveRequestsFromNode(served, origin);
    expect(await importAnswer(served, { path: "/dropped.js" })).toBe(
      `Failed to fetch dynamically imported module: ${origin}/dropped.js`,
    );
    // Waits for the route's handler to end; a rejection it left is reported
    // once the microtasks it queued have run, before the next turn's callbacks.
    await served.unrouteAll({ behavior: "wait" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(rejections).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      `[browser] ${origin}/dropped.js was not served: socket hang up\n`,
    );
  } finally {
    log.mockRestore();
    process.off("unhandledRejection", noteRejection);
    await browser.close();
  }
});
