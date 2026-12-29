import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { configureGitRoute, gitRouteParameters } from "./hostEnv";
import { forgeAuthRequired } from "./workspace/forgeAuth";

// The task's intent (Azure Repos, part 1 of issue 408): HTTPS clones, fetches
// and pushes for every Azure Repos address spelling reach the app's git
// endpoint, with real git reading the route's settings.
const ENDPOINT = "http://127.0.0.1:41999";

function route(hosts: string[], origins: string[] = []): void {
  configureGitRoute({
    endpoint: ENDPOINT,
    helper: "/unused/helper",
    hosts: () => hosts,
    origins: () => origins,
    resetHosts: () => hosts,
    taskKey: () => "/unused/key",
    fetchKey: () => "/unused/key",
    operationKey: () => ({ file: "/unused/key", done: () => {} }),
  });
}

/** Where git sends `address`, as its own `ls-remote --get-url` reads the route's settings. */
function routedTo(address: string): string {
  return execFileSync("git", ["ls-remote", "--get-url", address], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: "/nonexistent",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_PARAMETERS: gitRouteParameters().join(" "),
    },
  }).trim();
}

afterEach(() => configureGitRoute(undefined));

describe("the git route for an Azure DevOps organization", { timeout: 30_000 }, () => {
  it("sends every HTTPS spelling of its addresses to the endpoint under the organization's host", () => {
    route(["contoso.visualstudio.com"]);
    const at = `${ENDPOINT}/forge/contoso.visualstudio.com`;
    expect(routedTo("https://dev.azure.com/contoso/Platform/_git/api")).toBe(
      `${at}/Platform/_git/api`,
    );
    expect(routedTo("https://contoso@dev.azure.com/contoso/Platform/_git/api")).toBe(
      `${at}/Platform/_git/api`,
    );
    expect(routedTo("https://contoso.visualstudio.com/Platform/_git/api")).toBe(
      `${at}/Platform/_git/api`,
    );
    expect(
      routedTo("https://contoso@contoso.visualstudio.com/DefaultCollection/Platform/_git/api"),
    ).toBe(`${at}/DefaultCollection/Platform/_git/api`);
  });

  it("routes a project's address with capitals in its organization exactly as the project was added", () => {
    const origin = "https://dev.azure.com/Contoso/Platform/_git/api";
    route(["contoso.visualstudio.com"]);
    expect(routedTo(origin)).toBe(origin);
    route(
      ["contoso.visualstudio.com"],
      [origin, "https://Contoso@Contoso.visualstudio.com/Web/_git/site"],
    );
    const at = `${ENDPOINT}/forge/contoso.visualstudio.com`;
    expect(routedTo(origin)).toBe(`${at}/Platform/_git/api`);
    expect(routedTo("https://Contoso@Contoso.visualstudio.com/Web/_git/site")).toBe(
      `${at}/Web/_git/site`,
    );
    // A project of another organization adds no route for this one.
    route(["contoso.visualstudio.com"], ["https://dev.azure.com/Fabrikam/Platform/_git/api"]);
    expect(routedTo("https://dev.azure.com/Fabrikam/Platform/_git/api")).toBe(
      "https://dev.azure.com/Fabrikam/Platform/_git/api",
    );
  });

  it("never writes a token an origin carries into the settings every child process gets", () => {
    const origin = "https://user:s3cr3t-token@dev.azure.com/Contoso/Platform/_git/api";
    route(["contoso.visualstudio.com"], [origin]);
    expect(gitRouteParameters().join(" ")).not.toContain("s3cr3t-token");
  });

  it("reads the origins once for a spawn, and not at all when no Azure organization is routed", () => {
    let reads = 0;
    const origins = () => {
      reads += 1;
      return [];
    };
    configureGitRoute({
      endpoint: ENDPOINT,
      helper: "/unused/helper",
      hosts: () => ["contoso.visualstudio.com", "fabrikam.visualstudio.com"],
      resetHosts: () => [],
      origins,
      taskKey: () => "/unused/key",
      fetchKey: () => "/unused/key",
      operationKey: () => ({ file: "/unused/key", done: () => {} }),
    });
    gitRouteParameters();
    expect(reads).toBe(1);
    configureGitRoute({
      endpoint: ENDPOINT,
      helper: "/unused/helper",
      hosts: () => ["github.com"],
      resetHosts: () => [],
      origins,
      taskKey: () => "/unused/key",
      fetchKey: () => "/unused/key",
      operationKey: () => ({ file: "/unused/key", done: () => {} }),
    });
    gitRouteParameters();
    expect(reads).toBe(1);
  });

  it("leaves SSH, another organization and an organization with no sign-in to their own routes", () => {
    route(["contoso.visualstudio.com"]);
    expect(routedTo("git@ssh.dev.azure.com:v3/contoso/Platform/api")).toBe(
      "git@ssh.dev.azure.com:v3/contoso/Platform/api",
    );
    expect(routedTo("https://dev.azure.com/fabrikam/Platform/_git/api")).toBe(
      "https://dev.azure.com/fabrikam/Platform/_git/api",
    );
    route([]);
    expect(routedTo("https://dev.azure.com/contoso/Platform/_git/api")).toBe(
      "https://dev.azure.com/contoso/Platform/_git/api",
    );
  });
});

describe("a refused fetch from Azure Repos", { timeout: 30_000 }, () => {
  const prompt =
    "fatal: could not read Username for 'https://dev.azure.com': terminal prompts disabled";

  it("waits for the organization's sign-in whichever address the project was added with", () => {
    for (const origin of [
      "https://dev.azure.com/contoso/Platform/_git/api",
      "https://contoso@dev.azure.com/contoso/Platform/_git/api",
    ]) {
      expect(forgeAuthRequired(origin, new Error(prompt), [])).toMatchObject({
        host: "contoso.visualstudio.com",
      });
    }
    expect(
      forgeAuthRequired(
        "https://contoso.visualstudio.com/Platform/_git/api",
        new Error(
          "fatal: Authentication failed for 'https://contoso.visualstudio.com/Platform/_git/api/'",
        ),
        [],
      ),
    ).toMatchObject({ host: "contoso.visualstudio.com" });
  });

  it("does not wait for a sign-in on an SSH address, which uses the person's own key", () => {
    expect(
      forgeAuthRequired(
        "git@ssh.dev.azure.com:v3/contoso/Platform/api",
        new Error("git@ssh.dev.azure.com: Permission denied (publickey)."),
        [],
      ),
    ).toBeUndefined();
  });
});
