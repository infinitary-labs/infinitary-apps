import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { computerForgesOf } from "../../../computers/signInsReport";
import { ForgeSignInStore, ForgeSignIns } from "../../signIns";
import { azureApiBaseFor } from "./client";
import { AZURE_GIT_USER, createAzureServer } from "./signIn";

// The task's intent (Azure Repos, part 1 of issue 408): sign in to one
// Azure DevOps organization with a personal access token. The answers follow
// Azure DevOps's published shape for connectionData (REST API 7.1).
const HOST = "contoso.visualstudio.com";
const BASE = "https://dev.azure.com/contoso";
// A personal access token is 52 letters and digits; disposable.
const KEY = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4y5z6";

const connectionData = {
  authenticatedUser: {
    id: "3b1c0f0a-5d6e-4f70-9a11-0c2d4e6f8a10",
    providerDisplayName: "Joana Silva",
  },
  instanceId: "5c2a7f0e-6a3d-4b10-8f6e-1a2b3c4d5e6f",
};

function responder(reply: (path: string) => Response) {
  return vi.fn<typeof fetch>(async (input, init) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Basic ${Buffer.from(`:${KEY}`).toString("base64")}`,
    );
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("X-TFS-FedAuthRedirect")).toBe("Suppress");
    const url = new URL(String(input));
    // connectionData is a preview resource: the real service answers 400 to a plain 7.1.
    const preview = url.pathname.endsWith("/_apis/connectionData");
    if (url.searchParams.get("api-version") !== (preview ? "7.1-preview.1" : "7.1"))
      return new Response(null, { status: 400 });
    url.searchParams.delete("api-version");
    return reply(decodeURIComponent(url.pathname.replace(/^\/contoso/, "") + url.search));
  });
}

describe("Azure DevOps sign-in by personal access token", () => {
  function service(fetcher: typeof fetch) {
    const store = new ForgeSignInStore(join(scratchDir("fm-azure-key-"), "forges"));
    const options = {
      store,
      providers: [],
      servers: [createAzureServer({ apiBaseFor: () => BASE, fetch: fetcher })],
      projectsOn: () => 0,
      push: () => {},
    };
    return { store, options, signIns: new ForgeSignIns(options) };
  }

  it("keeps a verified token under the organization's host, whichever address named it, and shows it nowhere", async () => {
    let status = 200;
    const fetcher = responder(() =>
      status === 200 ? Response.json(connectionData) : new Response(null, { status }),
    );
    const { store, options, signIns } = service(fetcher);
    status = 401;
    expect(
      await signIns.signInWithKey({
        kind: "azure",
        address: "https://dev.azure.com/Contoso",
        key: KEY,
      }),
    ).toEqual({ ok: false, problem: "refused", host: HOST });
    expect(store.read(HOST)).toBeUndefined();
    status = 200;
    expect(
      await signIns.signInWithKey({
        kind: "azure",
        address: "https://dev.azure.com/Contoso/Platform/_git/api",
        key: KEY,
      }),
    ).toEqual({ ok: true, host: HOST });
    expect(store.read(HOST)).toMatchObject({
      token: KEY,
      kind: "azure",
      gitUser: AZURE_GIT_USER,
      login: "Joana Silva",
      user: connectionData.authenticatedUser.id,
    });
    expect(JSON.stringify(signIns.view())).not.toContain(KEY);
    // A computer reports its Azure DevOps host, so its row shows the sign-in made there; a window's Add project, which lists repositories an organization does not offer here, draws no button for it.
    expect(computerForgesOf(signIns.view()).hosts.map((entry) => entry.host)).toContain(HOST);
    expect(signIns.windowView().hosts.map((entry) => entry.host)).not.toContain(HOST);
    expect(readFileSync(join(store.root, "health.log"), "utf8")).not.toContain(KEY);
    const restarted = new ForgeSignIns(options);
    expect(await restarted.token(HOST)).toBe(KEY);
    expect(restarted.gitHosts()).toContain(HOST);
    expect(restarted.nameOf(HOST)).toBe("dev.azure.com/contoso");
  });

  // The service's own answer, found against a public organization: a refused key reads as its anonymous user.
  it("refuses a key an organization with public projects answers with its anonymous user, keeping nothing", async () => {
    const anonymous = {
      authenticatedUser: {
        id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        providerDisplayName: "Anonymous",
      },
    };
    const { store, signIns } = service(responder(() => Response.json(anonymous)));
    expect(
      await signIns.signInWithKey({
        kind: "azure",
        address: "https://dev.azure.com/contoso",
        key: KEY,
      }),
    ).toEqual({ ok: false, problem: "refused", host: HOST });
    expect(store.read(HOST)).toBeUndefined();
  });

  it("does not take an answer past the byte cap for Azure DevOps's, keeping nothing", async () => {
    // A valid connection data answer padded with two-byte letters: more bytes than the cap, fewer characters.
    const tooLarge = () =>
      new Response(JSON.stringify({ ...connectionData, note: "é".repeat(200 * 1024) }));
    const { store, signIns } = service(responder(tooLarge));
    expect(
      await signIns.signInWithKey({ kind: "azure", address: "dev.azure.com/contoso", key: KEY }),
    ).toEqual({ ok: false, problem: "not-server", host: HOST });
    expect(store.read(HOST)).toBeUndefined();
  });

  it("says unreachable, not Azure DevOps and no organization, and keeps nothing for each", async () => {
    let answer: () => Response | Promise<Response> = () => Response.json(connectionData);
    const { store, signIns } = service(responder(() => answer() as Response));
    const attempt = (address: string, key = KEY) =>
      signIns.signInWithKey({ kind: "azure", address, key });
    answer = () => new Response(null, { status: 503 });
    expect(await attempt("contoso.visualstudio.com")).toMatchObject({ problem: "unreachable" });
    answer = () => new Response(null, { status: 404 });
    expect(await attempt("contoso.visualstudio.com")).toMatchObject({ problem: "not-server" });
    // Azure DevOps answers a token it does not accept with a sign-in page, status 203.
    answer = () => new Response("<html>Sign in</html>", { status: 203 });
    expect(await attempt("contoso.visualstudio.com")).toMatchObject({ problem: "refused" });
    answer = () => Response.json({ hello: "world" });
    expect(await attempt("contoso.visualstudio.com")).toMatchObject({ problem: "not-server" });
    // A token's shape is checked before anything is asked.
    expect(await attempt("contoso.visualstudio.com", "short")).toMatchObject({ problem: "key" });
    // `dev.azure.com` with no organization names no host to sign in to.
    expect(await attempt("https://dev.azure.com/")).toEqual({
      ok: false,
      problem: "address",
      host: null,
    });
    expect(store.read(HOST)).toBeUndefined();
  });

  it("asks the organization's own API, which a test names only outside a packaged app", () => {
    expect(azureApiBaseFor(HOST, { packaged: true })).toBe(BASE);
    const env = { INFINITARY_AZURE_DEVOPS_API_URL: "http://127.0.0.1:9/" };
    expect(azureApiBaseFor(HOST, { packaged: false, env })).toBe("http://127.0.0.1:9/contoso");
    expect(azureApiBaseFor(HOST, { packaged: true, env })).toBe(BASE);
  });
});
