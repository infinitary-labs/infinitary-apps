import { request as httpRequest } from "node:http";
import type { BrowserContext, Request, Route } from "@playwright/test";
import { PlaywrightBrowserProvider, playwright } from "@vitest/browser-playwright";
import type { BrowserProviderOption, TestProject } from "vitest/node";

type PlaywrightOptions = NonNullable<Parameters<typeof playwright>[0]>;

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** The server's last full answers, by address, each with the entity tag it came with. */
export type KeptAnswers = Map<string, Answer & { etag: string }>;

interface Fetched {
  answer: Answer;
  etag: string | undefined;
}

type OpenPageOptions = Parameters<PlaywrightBrowserProvider["openPage"]>[2];

const OK = 200;
const NOT_MODIFIED = 304;

/**
 * Serves every request a page in `context` makes to `origin` from Node,
 * except a page's or frame's document.
 *
 * Chromium keeps at most six HTTP/1.1 connections to one host and queues a
 * page's other requests behind them. When any address on the computer
 * changes, as it does whenever a Docker container or network starts or stops,
 * Chromium fails every queued request with ERR_NETWORK_CHANGED. A test page
 * loading its modules queues hundreds, and a module that failed to load
 * fails every later import of it in that page, as "Failed to fetch
 * dynamically imported module". A request served here never waits in that
 * queue. Chromium offers no switch to ignore address changes.
 *
 * A document stays on Chromium's own network: a served document has no
 * address space, so Chromium's Local Network Access check refuses its
 * WebSocket to loopback, which is Vitest's connection to the page. A
 * document is one request, and with the modules served here its connection
 * never waits in the queue.
 *
 * Playwright turns off Chromium's HTTP cache for a context with a route, and
 * each test file's frame imports the same modules again, most of them
 * megabytes of catalogs, so Node keeps the cache instead: it asks the server
 * again with the entity tag of its last answer, as Chromium's cache does, and
 * reuses that answer's body on a 304. Fetching every body again costs a run
 * about a third more time than Chromium's own network.
 */
export async function serveRequestsFromNode(
  context: BrowserContext,
  origin: string,
  kept: KeptAnswers = new Map(),
): Promise<void> {
  let contextClosed = false;
  context.on("close", () => {
    contextClosed = true;
  });
  const note = (route: Route, error: unknown) => {
    if (!contextClosed && !askerClosed(route))
      process.stderr.write(
        `[browser] ${route.request().url()} was not served: ${error instanceof Error ? error.message : String(error)}\n`,
      );
  };
  // The handler never rejects: a rejected route handler is an unhandled
  // rejection in Vitest's own process, which ends the whole run at once. A
  // request Node could not get fails in the page, as it would on Chromium's
  // own network. Playwright refuses an answer or a failure once the page or
  // its browser has gone, and counts a route handled once it sent the answer,
  // so a refused answer cannot fail the request as well. Each cause goes to
  // the run's log unless the page or its context closed first.
  await context.route(
    (url) => url.origin === origin,
    async (route) => {
      if (route.request().isNavigationRequest()) return route.fallback();
      let answer: Answer;
      try {
        answer = await fetchKept(route.request(), kept);
      } catch (error) {
        note(route, error);
        return route.abort("failed").catch((refused: unknown) => note(route, refused));
      }
      await route.fulfill(answer).catch((refused: unknown) => note(route, refused));
    },
  );
}

async function fetchKept(request: Request, kept: KeptAnswers): Promise<Answer> {
  const url = request.url();
  const known = request.method() === "GET" ? kept.get(url) : undefined;
  const headers = { ...request.headers(), ...(known && { "if-none-match": known.etag }) };
  const { answer, etag } = await fetchAnswer(request, headers);
  if (known && answer.status === NOT_MODIFIED) return known;
  if (request.method() === "GET" && answer.status === OK && etag)
    kept.set(url, { ...answer, etag });
  else kept.delete(url);
  return answer;
}

/** Headers about Node's own connection to the server, which the page's answer does not carry. */
const CONNECTION_HEADERS = new Set(["connection", "keep-alive", "transfer-encoding"]);

/**
 * Node's own HTTP client rather than `fetch`, which decodes a compressed
 * body and gives up on an answer after five minutes: the page gets the
 * server's bytes as they came, and waits for them as long as Chromium would,
 * as a cold transform on a busy computer can need. A redirect reaches the
 * page as the server sent it, and Chromium asks for its target through the
 * routes.
 */
function fetchAnswer(request: Request, headers: Record<string, string>): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    const sent = httpRequest(request.url(), { method: request.method(), headers }, (received) => {
      const chunks: Buffer[] = [];
      received.on("data", (chunk: Buffer) => chunks.push(chunk));
      received.on("error", reject);
      received.on("end", () => {
        const answerHeaders: Record<string, string> = {};
        for (const [name, value] of Object.entries(received.headers))
          if (value !== undefined && !CONNECTION_HEADERS.has(name))
            answerHeaders[name] = Array.isArray(value) ? value.join("\n") : value;
        resolve({
          answer: {
            // Node types `statusCode` for a server's request too; a client's answer always has one.
            status: received.statusCode ?? 0,
            headers: answerHeaders,
            body: Buffer.concat(chunks),
          },
          etag: received.headers.etag,
        });
      });
    });
    sent.on("error", reject);
    sent.end(request.postDataBuffer() ?? undefined);
  });
}

/** Only a page's request has a frame; a service worker's has none. */
function askerClosed(route: Route): boolean {
  const request = route.request();
  return request.serviceWorker() === null && request.frame().page().isClosed();
}

/**
 * Vitest's Playwright provider, with each session's page served by
 * `serveRequestsFromNode` from its first request: the page opens on a blank
 * document, its context takes the route, and only then does it open Vitest's
 * page. A session's page opens again in the same context, which keeps its
 * route. Every context shares one cache, as one browser's pages share theirs.
 */
class ServedRequestsProvider extends PlaywrightBrowserProvider {
  private readonly served = new WeakSet<BrowserContext>();
  private readonly kept: KeptAnswers = new Map();

  override async openPage(sessionId: string, url: string, options: OpenPageOptions): Promise<void> {
    await super.openPage(sessionId, "about:blank", options);
    const { context, page } = this.getCommandsContext(sessionId);
    if (!this.served.has(context)) {
      this.served.add(context);
      await serveRequestsFromNode(context, new URL(url).origin, this.kept);
    }
    await page.goto(url, { timeout: 0 });
  }
}

/** `playwright(options)` from `@vitest/browser-playwright`, with the page's requests served from Node. */
export function playwrightServingRequests(
  options: PlaywrightOptions,
): BrowserProviderOption<PlaywrightOptions> {
  return {
    ...playwright(options),
    providerFactory: (project: TestProject) => new ServedRequestsProvider(project, options),
  };
}
