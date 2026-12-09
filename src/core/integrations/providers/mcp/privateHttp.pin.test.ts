import type { IncomingMessage, RequestOptions } from "node:http";
import type { AddressInfo } from "node:net";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { type NotesHttpServer, serveNotesHttp } from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { openInMemoryDatabase } from "../../../storage/db";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { mcpIntegration } from "./mcpIntegration";
import { McpServerStore } from "./store";

type LookupCall = { hostname: string; addresses: readonly string[] };

const pin = vi.hoisted(() => ({
  lookups: [] as LookupCall[],
  targetPort: 0,
}));

vi.mock("node:http", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:http")>();
  const wrappedRequest = (
    input: string | URL | RequestOptions,
    optsOrCb?: RequestOptions | ((res: IncomingMessage) => void),
    maybeCb?: (res: IncomingMessage) => void,
  ) => {
    const options = typeof optsOrCb === "function" ? ({} as RequestOptions) : (optsOrCb ?? {});
    const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
    const url = input instanceof URL ? input : new URL(String(input));

    // Only intercept pinned requests to non-loopback hosts when targetPort is active.
    if (pin.targetPort > 0 && url.hostname !== "127.0.0.1" && url.hostname !== "::1") {
      if (options.lookup) {
        options.lookup(url.hostname, { all: true } as never, (_err, list) => {
          const rows = Array.isArray(list) ? list : [];
          pin.lookups.push({
            hostname: url.hostname,
            addresses: rows.map((entry: { address: string }) => entry.address),
          });
        });
      }
      const forwardedUrl = new URL(
        `http://127.0.0.1:${pin.targetPort}${url.pathname}${url.search}`,
      );
      const { lookup: _dropLookup, family: _dropFamily, ...rest } = options;
      return real.request(
        forwardedUrl,
        {
          ...rest,
          family: 4,
          headers: { ...(rest.headers ?? {}), host: url.host },
        },
        cb,
      );
    }
    return real.request(input as string, options, cb as (res: IncomingMessage) => void);
  };
  return { ...real, request: wrappedRequest, default: { ...real, request: wrappedRequest } };
});

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  pin.lookups = [];
  pin.targetPort = 0;
  while (cleanup.length) {
    const fn = cleanup.pop();
    if (fn) await fn();
  }
});

describe("MCP private-network HTTP integration through pinned transport", () => {
  it("adds, reads fenced results, runs approved writes, persists network, and restarts cleanly", async () => {
    const http: NotesHttpServer = await serveNotesHttp("modern");
    cleanup.push(() => http.close());
    pin.targetPort = new URL(http.url).port ? Number(new URL(http.url).port) : 80;

    let dnsAnswers: readonly string[] = ["192.168.1.50"];
    const root = scratchDir("mcp-private-pin-");
    const db = openInMemoryDatabase();
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, { id: "task-priv-1", title: "Read intranet notes", status: "idle" });
    cleanup.push(async () => {
      db.close();
    });

    const makeService = () => {
      let svc: IntegrationsService | undefined;
      const binding = mcpIntegration({
        root,
        env: () => hostEnv(),
        belowUi: (file, args) => ({ file, args: [...args] }),
        cwd: () => root,
        version: "0.0.0-test",
        changed: () => svc?.changed(),
        resolve: async () => dnsAnswers,
        open: async () => {},
        now: () => Date.now(),
      });
      svc = new IntegrationsService({
        bindings: [binding],
        store: new IntegrationSettingsStore(root),
        asks: {
          keep: (taskId, ask) => tasks.delivery.keepWriteAsk(taskId, ask),
          take: (taskId, askId) => tasks.delivery.takeWriteAsk(taskId, askId),
          record: (taskId, askId, outcome) =>
            tasks.delivery.recordWriteAskOutcome(taskId, askId, outcome),
        },
      });
      return svc;
    };

    const service = makeService();
    cleanup.push(() => service.dispose());

    const privateRuns = `http://mcp.corp.internal:${pin.targetPort}/mcp`;
    const added = await service.add("mcp", { name: "Office Notes", runs: privateRuns });
    expect(added.id).toBe("mcp-office-notes");

    // Verify private network class was persisted in mcp.json and pinned lookup resolved to 192.168.1.50.
    const saved = new McpServerStore(root).read();
    expect(saved?.[0]).toMatchObject({
      id: "mcp-office-notes",
      runs: privateRuns,
      network: "private",
    });
    expect(pin.lookups.length).toBeGreaterThan(0);
    expect(pin.lookups.every((call) => call.addresses.includes("192.168.1.50"))).toBe(true);

    // Read tool call succeeds with mcp-data fence.
    allowIntegrationReads(service);
    const readRes = await service.call(
      { kind: "task", taskId: "task-priv-1" },
      "Office Notes",
      "list_notes",
      {},
      "List intranet notes",
    );
    const spans = fencedSpans(readRes.text);
    expect(spans.map((span) => span.label)).toEqual(["mcp-data"]);
    expect(spans[0]?.words).toContain("milk");

    // Write tool call asks first, runs once approved, and persists to the private HTTP server.
    const change = await service.call(
      { kind: "task", taskId: "task-priv-1" },
      "Office Notes",
      "add_note",
      { text: "Private HTTP note" },
      "Add note",
    );
    expect(change.text).toContain("The app raised its approval card");
    expect(http.book.notes).not.toContain("Private HTTP note");
    const ask = tasks.get("task-priv-1")?.delivery?.writeAsks?.[0];
    expect(ask).toMatchObject({
      kind: "integration",
      integration: "mcp-office-notes",
      action: "add_note",
    });
    const click = await service.sendAsk("task-priv-1", ask?.id ?? "");
    expect(click.outcome).toEqual({ kind: "ran" });
    expect(http.book.notes).toContain("Private HTTP note");

    // Simulate app restart reading persisted network: "private" and reconnecting.
    await service.dispose();
    pin.lookups = [];
    const restarted = makeService();
    cleanup.push(() => restarted.dispose());
    allowIntegrationReads(restarted);
    const afterRestart = await restarted.call(
      { kind: "task", taskId: "task-priv-1" },
      "Office Notes",
      "list_notes",
      {},
      "List after restart",
    );
    expect(afterRestart.text).toContain("Private HTTP note");
    expect(pin.lookups.some((call) => call.addresses.includes("192.168.1.50"))).toBe(true);

    // Mid-session DNS rebinding to public IP is blocked before dialing.
    dnsAnswers = ["93.184.215.14"];
    await expect(
      restarted.call(
        { kind: "task", taskId: "task-priv-1" },
        "Office Notes",
        "list_notes",
        {},
        "Read during rebind",
      ),
    ).resolves.toMatchObject({
      refused: "refused",
      text: expect.stringContaining(
        "now points somewhere other than when it was added; remove it and add it again.",
      ),
    });
  });

  it("refuses private plain HTTP 401 OAuth challenge before opening browser and refuses HTTP redirects", async () => {
    const httpMod = await import("node:http");
    // 1. Private 401 OAuth server over plain http://
    const oauthServer = httpMod.createServer((_req, res) => {
      res.writeHead(401, {
        "www-authenticate":
          'Bearer resource_metadata="http://oauth.corp.internal/.well-known/oauth-protected-resource"',
      });
      res.end("Unauthorized");
    });
    await new Promise<void>((done) => oauthServer.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => oauthServer.close(() => done())));
    pin.targetPort = (oauthServer.address() as AddressInfo).port;

    const root = scratchDir("mcp-private-oauth-");
    const open = vi.fn(async (_url: string) => {});
    let svc: IntegrationsService | undefined;
    const secrets = integrationKeys();
    const binding = mcpIntegration({
      root,
      env: () => hostEnv(),
      belowUi: (file, args) => ({ file, args: [...args] }),
      cwd: () => root,
      version: "0.0.0-test",
      changed: () => svc?.changed(),
      keys: secrets.keys,
      resolve: async () => ["10.0.0.5"],
      open,
      now: () => Date.now(),
    });
    svc = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(root),
      asks: {
        keep: () => {},
        take: () => ({ refused: "not taken" }),
        record: () => {},
      },
    });
    cleanup.push(() => svc!.dispose());

    await expect(
      svc.add(
        "mcp",
        { name: "Private OAuth", runs: `http://oauth.corp.internal:${pin.targetPort}/mcp` },
        true,
      ),
    ).rejects.toThrow(/over plain http, and a sign-in needs https outside this computer/);
    expect(open).not.toHaveBeenCalled();
    expect(svc.view().integrations).toEqual([]);

    // 2. Private 307 redirect is refused without following redirect
    const redirectServer = httpMod.createServer((_req, res) => {
      res.writeHead(307, { location: "http://169.254.169.254/latest" });
      res.end();
    });
    await new Promise<void>((done) => redirectServer.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => redirectServer.close(() => done())));
    pin.targetPort = (redirectServer.address() as AddressInfo).port;

    await expect(
      svc.add("mcp", {
        name: "Private Redirect",
        runs: `http://redir.corp.internal:${pin.targetPort}/mcp`,
      }),
    ).rejects.toThrow(/redirected/);
    expect(svc.view().integrations).toEqual([]);
  });
});
