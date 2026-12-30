/**
 * INF-2394: fixture ownership follows the product reader.
 * @journey-area src/core/forge/providers/azure/
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

/**
 * A local stand-in for one Azure DevOps organization's REST API (`docs/forge.md`,
 * "Azure DevOps sign-in and projects"): the connection data, project and
 * repository answers the app reads, in the shapes of REST API 7.1, behind
 * the Basic sign-in Azure DevOps asks for. A key it does not hold is
 * refused with its sign-in page, status 203, as Azure DevOps refuses one.
 * The app finds it through `INFINITARY_AZURE_DEVOPS_API_URL`, which only an
 * unpackaged app reads. Nothing here reaches dev.azure.com.
 */
export const AZURE_ORGANIZATION = "contoso";
export const AZURE_HOST = "contoso.visualstudio.com";
export const AZURE_KEY = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4y5z6";
export const AZURE_LOGIN = "Joana Silva";
/** What each project holds, in the order the organization lists its projects. */
export const AZURE_PROJECTS: Record<string, string[]> = {
  Platform: ["api", "web"],
  "Web Site": ["site"],
};

/** An Azure DevOps sign-in already made, exactly where the app keeps one. */
export function seedAzureSignIn(userDataDir: string): void {
  const forges = join(userDataDir, "forges");
  mkdirSync(join(forges, AZURE_HOST), { recursive: true, mode: 0o700 });
  chmodSync(forges, 0o700);
  writeFileSync(
    join(forges, AZURE_HOST, "sign-in.json"),
    `${JSON.stringify({
      token: AZURE_KEY,
      scopes: [],
      login: AZURE_LOGIN,
      createdAt: 1,
      kind: "azure",
      gitUser: "infinitary",
    })}\n`,
    { mode: 0o600 },
  );
}

export async function startAzureStub() {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://stub");
    requests.push(`${request.method} ${url.pathname}`);
    const send = (status: number, body?: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const [, organization, ...path] = url.pathname.split("/");
    if (organization !== AZURE_ORGANIZATION) return send(404);
    const sent = Buffer.from(
      (request.headers.authorization ?? "").replace(/^Basic /, ""),
      "base64",
    ).toString();
    // A private organization refuses a wrong key with 401 once the redirect is suppressed.
    if (sent !== `:${AZURE_KEY}`) return send(401);
    const route = path.map(decodeURIComponent).join("/");
    if (route === "_apis/connectionData") {
      // The real service answers a non-preview version of this resource with 400.
      if (url.searchParams.get("api-version") !== "7.1-preview.1") return send(400);
      return send(200, {
        authenticatedUser: {
          id: "3b1c0f0a-5d6e-4f70-9a11-0c2d4e6f8a10",
          providerDisplayName: AZURE_LOGIN,
        },
      });
    }
    if (route === "_apis/git/repositories")
      return send(200, {
        value: Object.entries(AZURE_PROJECTS).flatMap(([project, names]) =>
          names.map((name) => ({
            name,
            isDisabled: false,
            project: { name: project, visibility: "private" },
          })),
        ),
      });
    if (route === "_apis/projects")
      return send(200, { value: Object.keys(AZURE_PROJECTS).map((name) => ({ name })) });
    const repositories = /^([^/]+)\/_apis\/git\/repositories$/.exec(route);
    const names = repositories ? AZURE_PROJECTS[repositories[1] as string] : undefined;
    if (repositories && names)
      return send(200, {
        value: names.map((name) => ({
          name,
          isDisabled: false,
          project: { name: repositories[1], visibility: "private" },
        })),
      });
    send(404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    env: { INFINITARY_AZURE_DEVOPS_API_URL: base },
    /** Every request, `METHOD /path` (query dropped). */
    requests: () => [...requests],
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type AzureStub = Awaited<ReturnType<typeof startAzureStub>>;
