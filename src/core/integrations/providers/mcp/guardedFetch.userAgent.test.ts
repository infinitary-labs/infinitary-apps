import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  guardedMcpFetch,
  guardedSignInFetch,
  heldApiFetch,
  holdMcpDestination,
} from "./guardedFetch";

/**
 * Issue #1547 (outside): an MCP server behind a firewall that refuses a
 * request with no User-Agent answers 403 before it can ask for a sign-in, so
 * the sign-in never starts. The MCP client's requests to a server, and to its
 * sign-in, name Infinitary instead; the Slack and X event requests that share
 * the guarded fetch send what they did before.
 */

const open: Server[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serveFirewalled(): Promise<{ origin: string; seen: (string | undefined)[] }> {
  const seen: (string | undefined)[] = [];
  const server = createServer((request, reply) => {
    seen.push(request.headers["user-agent"]);
    if (request.headers["user-agent"] === undefined) {
      reply.writeHead(403, { "content-type": "text/plain" });
      reply.end("Request blocked");
      return;
    }
    reply.writeHead(401, {
      "www-authenticate": 'Bearer resource_metadata="https://x.example/doc"',
    });
    reply.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push(server);
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe("a request to a server behind a firewall that refuses no User-Agent", () => {
  it("reaches the server's sign-in ask when the MCP request is sent", async () => {
    const { origin, seen } = await serveFirewalled();
    const send = guardedMcpFetch(
      holdMcpDestination(`${origin}/mcp`, "local"),
      undefined,
      undefined,
      true,
    );
    const answer = await send(`${origin}/mcp`, { method: "POST", body: "{}" });
    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toContain("resource_metadata");
    expect(seen).toEqual(["infinitary"]);
  });

  it("reaches the server's sign-in ask when the sign-in's document is read", async () => {
    const { origin } = await serveFirewalled();
    const answer = await guardedSignInFetch("local")(
      `${origin}/.well-known/oauth-protected-resource`,
    );
    expect(answer.status).toBe(401);
  });

  it("keeps a User-Agent the caller wrote", async () => {
    const { origin, seen } = await serveFirewalled();
    const send = guardedMcpFetch(
      holdMcpDestination(`${origin}/mcp`, "local"),
      undefined,
      undefined,
      true,
    );
    await send(`${origin}/mcp`, { headers: { "User-Agent": "sdk-client/2" } });
    expect(seen).toEqual(["sdk-client/2"]);
  });

  it("sends nothing new on the requests a service's events make", async () => {
    const { origin, seen } = await serveFirewalled();
    const answer = await heldApiFetch(origin, "local", "Slack")(`${origin}/events`);
    expect(answer.status).toBe(403);
    expect(seen).toEqual([undefined]);
  });
});
