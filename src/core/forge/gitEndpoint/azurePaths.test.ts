import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { GitEndpoint, routeOf } from "./gitEndpoint";

// The task's intent (Azure Repos, part 1 of issue 408): git reaches an Azure
// DevOps repository, whose project may be named with a space, an accent or
// parentheses, through the endpoint, and no escape that names another path
// reaches the host (a maintainer's review of the pull request, item 3).
const HOST = "contoso.visualstudio.com";

let endpoint: GitEndpoint | undefined;
afterEach(() => {
  endpoint?.close();
  endpoint = undefined;
});

describe("the endpoint's paths for Azure DevOps", () => {
  it("reads a project's `_git` repository, with `%20` for a space, as git's own request", () => {
    expect(
      routeOf("GET", "Web%20Site/_git/site/info/refs", "?service=git-receive-pack", true),
    ).toEqual({
      kind: "refs",
      repository: "Web%20Site/_git/site",
      service: "git-receive-pack",
    });
    expect(
      routeOf("POST", "DefaultCollection/Platform/_git/api/git-upload-pack", "", true),
    ).toEqual({
      kind: "upload-pack",
      repository: "DefaultCollection/Platform/_git/api",
    });
    expect(
      routeOf("GET", "Platform/%2e%2e/_git/api/info/refs", "?service=git-upload-pack", true),
    ).toBe(undefined);
  });

  it("reads an accented name and a name with parentheses, and refuses an escaped separator, dot, percent or control byte", () => {
    const refs = (path: string) =>
      routeOf("GET", `${path}/info/refs`, "?service=git-upload-pack", true);
    expect(refs("Produ%C3%A7%C3%A3o/_git/App%20(old)")).toEqual({
      kind: "refs",
      repository: "Produ%C3%A7%C3%A3o/_git/App%20(old)",
      service: "git-upload-pack",
    });
    expect(refs("Platform/_git/App (old)")).toBeUndefined();
    for (const bad of ["%2F", "%2f", "%5C", "%2E", "%25", "%00", "%1F", "%7F"]) {
      expect(refs(`Platform${bad}x/_git/api`), bad).toBeUndefined();
    }
  });

  it("serves the host for a name's own characters and refuses an escape that names another path before the host sees it", async () => {
    endpoint = await GitEndpoint.open({
      keysDir: scratchDir("fm-azure-keys-"),
      createdFile: join(scratchDir("fm-azure-created-"), "created.json"),
      hosts: () => [HOST],
      signInFor: async () => undefined,
      ownedBranches: () => [],
      log: () => {},
    });
    const status = async (path: string) =>
      (await fetch(`${endpoint?.address}/forge/${HOST}/${path}`)).status;
    const refs = "info/refs?service=git-upload-pack";
    expect(await status(`Web%20Site/_git/site/${refs}`)).not.toBe(404);
    expect(await status(`Platform%2F_git/site/${refs}`)).toBe(404);
    expect(await status(`Platform/a%41/_git/site/${refs}`)).not.toBe(404);
    for (const bad of ["%2F", "%2f", "%5C", "%2E", "%2e", "%25", "%00", "%1F", "%7F", "%4"]) {
      expect(await status(`Platform${bad}x/_git/site/${refs}`), bad).toBe(404);
    }
    expect(await status(`Produ%C3%A7%C3%A3o/_git/App%20(old)/${refs}`)).not.toBe(404);
  });

  it("still refuses every escape but a space on a host that is not Azure DevOps", () => {
    expect(routeOf("GET", "Produ%C3%A7%C3%A3o/_git/a/info/refs", "?service=git-upload-pack")).toBe(
      undefined,
    );
    expect(routeOf("GET", "o/r%20x/info/refs", "?service=git-upload-pack")).toBeDefined();
  });
});
