import { mkdirSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { join } from "node:path";
import { createServer as createTlsServer } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customApiCaFixture } from "../../../tests/helpers/customApiCaFixture";
import { piStubRuntime } from "../../../tests/helpers/piStubRuntime";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claudeAddress } from "../claude/claudeAddress";
import { fixture, input, vault } from "../pi/customApiAccountsFixture";
import { createModelRuntime } from "../pi/modelRuntime";
import { proxyFor, reachesModel } from "./providerReach";
import { seatAddress, seatReaches } from "./seatReach";

const servers: Server[] = [];
/** Bytes a server read over its plain or opened connections, which must stay none. */
let read = "";

async function listen(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The server did not bind");
  return address.port;
}

let secure: number;
let plain: number;
beforeAll(async () => {
  const { leaf, leafKey } = customApiCaFixture(scratchDir("infinitary-reach-"));
  secure = await listen(
    createTlsServer({ cert: leaf, key: leafKey }, (socket) => {
      socket.on("error", () => {});
      socket.on("data", (piece) => {
        read += piece;
      });
    }),
  );
  plain = await listen(
    createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (piece) => {
        read += piece;
      });
    }),
  );
}, 15_000);

afterAll(async () => {
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
});

/** A proxy that opens what it is asked to on this computer, or answers `status`. */
async function proxy(status = "200 Connection established") {
  const asked: string[] = [];
  const port = await listen(
    createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", (head) => {
        asked.push(head.toString());
        socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
        if (!status.startsWith("200")) return socket.end();
        const through = connect(secure, "127.0.0.1");
        through.on("error", () => socket.destroy());
        socket.pipe(through).pipe(socket);
      });
    }),
  );
  return { port, asked };
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  servers.pop();
  return port;
}

describe("whether a model's address can be reached", () => {
  it("is a connection made, and closed with nothing sent", async () => {
    expect(await reachesModel({ url: `http://127.0.0.1:${plain}/v1` })).toBe(true);
    expect(await reachesModel({ url: `http://127.0.0.1:${await closedPort()}/v1` })).toBe(false);
    expect(read).toBe("");
  });

  it("goes by the person's proxy, its sign-in with it, to a server of the address's own name", async () => {
    const t = await proxy();
    const proxyEnv = { HTTPS_PROXY: `http://me:p%40ss@127.0.0.1:${t.port}` };
    // Its certificate is from an authority this computer does not know: it answered all the same.
    expect(await reachesModel({ url: "https://gateway.example.test/v1", proxyEnv })).toBe(true);
    expect(t.asked[0]).toContain("CONNECT gateway.example.test:443 HTTP/1.1");
    expect(t.asked[0]).toContain(
      `Proxy-Authorization: Basic ${Buffer.from("me:p@ss").toString("base64")}`,
    );
    // The same server answering for another name is a network that answers everything.
    expect(await reachesModel({ url: "https://api.example.test", proxyEnv })).toBe(false);
    expect(await reachesModel({ url: `https://127.0.0.1:${secure}` })).toBe(false);
    expect(read).toBe("");
  });

  it("is not reached where the proxy refuses it, or a server never makes the connection", async () => {
    const t = await proxy("502 Bad Gateway");
    const proxyEnv = { https_proxy: `127.0.0.1:${t.port}` };
    expect(await reachesModel({ url: "https://gateway.example.test", proxyEnv })).toBe(false);
    expect(await reachesModel({ url: `https://127.0.0.1:${plain}` }, 100)).toBe(false);
  });
});

describe("the proxy an address is asked through", () => {
  const through = (address: string, env: Record<string, string>) =>
    proxyFor(new URL(address), env)?.href;

  it("is the secure one for a secure address, and none for one the person reaches directly", () => {
    const env = { HTTPS_PROXY: "http://secure:1", HTTP_PROXY: "plain:2" };
    expect(through("https://api.test", env)).toBe("http://secure:1/");
    expect(through("http://api.test", env)).toBe("http://plain:2/");
    expect(through("https://api.test", {})).toBeUndefined();
    for (const list of ["*", "api.test", ".test", "*.test", "other, api.test:443"])
      expect(through("https://api.test", { ...env, NO_PROXY: list }), list).toBeUndefined();
    for (const list of ["pi.test", "api.test:8443", "other"])
      expect(through("https://api.test", { ...env, NO_PROXY: list }), list).toBe(
        "http://secure:1/",
      );
    expect(through("http://[::1]:11434", { ...env, NO_PROXY: "[::1]" })).toBeUndefined();
  });
});

describe("the address a seat's requests go to", () => {
  const MODEL = { provider: "fm-contract", id: "stub-1" };

  it("is the model's own through Pi, whose requests take a proxy only where Node was told to", async () => {
    const url = `http://127.0.0.1:${plain}`;
    const runtime = await piStubRuntime(url, MODEL);
    const ask = { model: MODEL, backend: "pi", runtime } as const;
    expect(await seatAddress(ask, {}, { HTTP_PROXY: "http://p:1" })).toEqual({ url });
    const env = { HTTP_PROXY: "http://p:1", NODE_USE_ENV_PROXY: "1" };
    expect(await seatAddress(ask, {}, env)).toEqual({ url, proxyEnv: env });
    expect(await seatReaches(ask)).toBe(true);
    expect(await seatReaches({ ...ask, model: { ...MODEL, id: "gone" } })).toBeUndefined();
  });

  it("is the saved one of a custom connection, which takes no proxy", async () => {
    const server = await fixture();
    const world = vault();
    const draft = world.vault.customPrepare(input(server.baseUrl));
    await world.vault.customCheck(draft.draftId ?? "", "operator-model");
    const account = await world.vault.customSave(draft.draftId ?? "", false);
    const runtime = await world.vault.runtimeFor(account.id);
    const model = { provider: account.providerId, id: "operator-model" };
    const ask = { model, backend: "pi", runtime } as const;
    const env = { HTTP_PROXY: "http://p:1", NODE_USE_ENV_PROXY: "1" };
    expect(await seatAddress(ask, {}, env)).toEqual({ url: server.baseUrl });
    const sent = server.requests.length;
    expect(await seatReaches(ask)).toBe(true);
    expect(server.requests).toHaveLength(sent);
  });

  it("is the one a sign-in names over the model's, read with no refresh of it", async () => {
    const dir = join(scratchDir("infinitary-reach-copilot-"), "store");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const signIn = {
      type: "oauth",
      refresh: "synthetic-refresh",
      access: "tid=synthetic;proxy-ep=proxy.enterprise.githubcopilot.com;st=x",
      // Long past: a request would refresh it first, and this read must not.
      expires: 1,
    };
    writeFileSync(join(dir, "auth.json"), JSON.stringify({ "github-copilot": signIn }), {
      mode: 0o600,
    });
    const runtime = await createModelRuntime({
      authPath: join(dir, "auth.json"),
      modelsPath: join(dir, "models.json"),
    });
    const id = runtime.getModels("github-copilot")[0]?.id ?? "";
    const model = { provider: "github-copilot", id };
    expect(runtime.getModel(model.provider, id)?.baseUrl).toBe(
      "https://api.individual.githubcopilot.com",
    );
    expect(await seatAddress({ model, backend: "pi", runtime }, {}, {})).toEqual({
      url: "https://api.enterprise.githubcopilot.com",
    });
  });

  it("is Anthropic's for Claude, or the one the person's or the organization's settings name", async () => {
    const settings = (...sources: { source: string; env: Record<string, string> }[]) =>
      (async () => ({
        effective: {},
        sources: sources.map(({ source, env }) => ({ source, settings: { env } })),
      })) as unknown as Parameters<typeof claudeAddress>[0];
    expect((await claudeAddress(settings())).url).toBe("https://api.anthropic.com");
    const person = {
      source: "user",
      env: { ANTHROPIC_BASE_URL: "https://gateway.test", HTTPS_PROXY: "http://mine:1" },
    };
    expect(await claudeAddress(settings(person))).toMatchObject({
      url: "https://gateway.test",
      proxyEnv: { HTTPS_PROXY: "http://mine:1" },
    });
    const organization = {
      source: "managed",
      env: { ANTHROPIC_BASE_URL: "https://work.test", HTTPS_PROXY: "http://work:1" },
    };
    expect(await claudeAddress(settings(organization, person))).toMatchObject({
      url: "https://work.test",
      proxyEnv: { HTTPS_PROXY: "http://work:1" },
    });
    expect(
      await seatReaches(
        { model: { provider: "anthropic-claude", id: "claude-opus-5-5" }, backend: "claude" },
        { claudeApiUrl: `http://127.0.0.1:${plain}` },
      ),
    ).toBe(true);
  });
});
