import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { ForgeSignInStore, ForgeSignIns } from "../../signIns";
import { azureApiBaseFor } from "./client";
import { AzureProjects } from "./projects";
import { AZURE_GIT_USER, createAzureServer } from "./signIn";

// The task's intent (Azure Repos, part 1 of issue 408): sign in to one
// Azure DevOps organization with a personal access token and list its
// repositories across projects. The answers follow Azure DevOps's published
// shapes for connectionData, projects and git repositories (REST API 7.1).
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

function repository(project: string, name: string, extra: object = {}) {
  return {
    id: `${project}-${name}`,
    name,
    isDisabled: false,
    project: { name: project, visibility: "private" },
    webUrl: `https://dev.azure.com/contoso/${project}/_git/${name}`,
    ...extra,
  };
}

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

function projectsWith(fetcher: typeof fetch, onSignInRejected?: () => void) {
  return new AzureProjects(HOST, "contoso", {
    token: async () => KEY,
    apiBaseUrl: BASE,
    fetch: fetcher,
    ...(onSignInRejected ? { onSignInRejected } : {}),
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

// An organization's whole repository list past the byte cap: two-byte letters, more bytes than the cap, fewer characters.
const tooLarge = () => new Response(JSON.stringify({ value: [], note: "é".repeat(200 * 1024) }));

describe("Azure DevOps projects", () => {
  // A real organization of 26 projects and 60 repositories was cut by the per-project call budget.
  it("lists every project's repositories in one call, however many projects there are", async () => {
    let calls = 0;
    const fetcher = responder((path) => {
      calls++;
      if (path !== "/_apis/git/repositories") return new Response(null, { status: 404 });
      return Response.json({
        value: Array.from({ length: 60 }, (_, index) =>
          repository(
            `Project ${index % 26}`,
            `repo${index}`,
            index === 7 ? { isDisabled: true } : {},
          ),
        ),
      });
    });
    const listed = await projectsWith(fetcher).listProjectsPaged();
    expect(calls).toBe(1);
    expect(listed.complete).toBe(true);
    expect(listed.projects).toHaveLength(59);
    expect(listed.projects[0]).toMatchObject({
      fullName: "Project 0/repo0",
      cloneUrl: "https://dev.azure.com/contoso/Project%200/_git/repo0",
    });
  });

  it("lists the repositories of every project, as project/repository with git's own address", async () => {
    const fetcher = responder((path) => {
      if (path === "/_apis/git/repositories") return tooLarge();
      if (path === "/_apis/projects?$top=100&$skip=0")
        return Response.json({ count: 2, value: [{ name: "Platform" }, { name: "Web Site" }] });
      if (path === "/Platform/_apis/git/repositories")
        return Response.json({
          count: 2,
          value: [
            repository("Platform", "api"),
            repository("Platform", "old", { isDisabled: true }),
          ],
        });
      if (path === "/Web Site/_apis/git/repositories")
        return Response.json({ count: 1, value: [repository("Web Site", "site")] });
      return new Response(null, { status: 404 });
    });
    const listed = await projectsWith(fetcher).listProjectsPaged();
    expect(listed.complete).toBe(true);
    expect(listed.projects).toEqual([
      {
        fullName: "Platform/api",
        cloneUrl: "https://dev.azure.com/contoso/Platform/_git/api",
        url: "https://dev.azure.com/contoso/Platform/_git/api",
        updatedAt: null,
        private: true,
      },
      {
        fullName: "Web Site/site",
        cloneUrl: "https://dev.azure.com/contoso/Web%20Site/_git/site",
        url: "https://dev.azure.com/contoso/Web%20Site/_git/site",
        updatedAt: null,
        private: true,
      },
    ]);
  });

  it("says the list was cut when the organization has more projects than one listing reads", async () => {
    const names = Array.from({ length: 100 }, (_, index) => ({ name: `P${index}` }));
    let calls = 0;
    const fetcher = responder((path) => {
      if (path === "/_apis/git/repositories") return tooLarge();
      calls++;
      if (path.startsWith("/_apis/projects")) return Response.json({ value: names });
      return Response.json({ value: [] });
    });
    const listed = await projectsWith(fetcher).listProjectsPaged();
    expect(listed.complete).toBe(false);
    expect(calls).toBe(30);
  });

  it("leaves out one project whose repository list is past the byte cap, lists the others and says the list was cut", async () => {
    const fetcher = responder((path) => {
      if (path === "/_apis/git/repositories") return tooLarge();
      if (path === "/_apis/projects?$top=100&$skip=0")
        return Response.json({ value: [{ name: "Huge" }, { name: "Platform" }] });
      // Two-byte letters: more than the cap in bytes, fewer characters than it.
      if (path === "/Huge/_apis/git/repositories")
        return new Response(JSON.stringify({ value: [], note: "é".repeat(200 * 1024) }));
      return Response.json({ value: [repository("Platform", "api")] });
    });
    const listed = await projectsWith(fetcher).listProjectsPaged();
    expect(listed.projects.map((project) => project.fullName)).toEqual(["Platform/api"]);
    expect(listed.complete).toBe(false);
  });

  it("looks one repository up by its exact project/name, and reads a missing one as none", async () => {
    const fetcher = responder((path) =>
      path === "/Platform/_apis/git/repositories/api"
        ? Response.json(repository("Platform", "api"))
        : new Response(null, { status: 404 }),
    );
    const projects = projectsWith(fetcher);
    expect(await projects.findProject("Platform/api")).toMatchObject({ fullName: "Platform/api" });
    expect(await projects.findProject("Platform/none")).toBeNull();
    expect(await projects.findProject("Platform")).toBeNull();
  });

  it("asks the health service to look again when Azure DevOps refuses the token", async () => {
    const rejected = vi.fn();
    const fetcher = responder(() => new Response(null, { status: 401 }));
    await expect(projectsWith(fetcher, rejected).listProjects()).rejects.toMatchObject({
      failure: "sign-in",
    });
    expect(rejected).toHaveBeenCalledOnce();
  });
});
