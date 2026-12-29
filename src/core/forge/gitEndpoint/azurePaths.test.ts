import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { GitEndpoint, routeOf } from "./gitEndpoint";

// The task's intent (Azure Repos, part 1 of issue 408): git reaches an Azure
// DevOps repository, whose project may be named with a space, through the
// endpoint, and no other encoded path reaches the host.
const HOST = "contoso.visualstudio.com";

let endpoint: GitEndpoint | undefined;
afterEach(() => {
  endpoint?.close();
  endpoint = undefined;
});

describe("the endpoint's paths for Azure DevOps", () => {
  it("reads a project's `_git` repository, with `%20` for a space, as git's own request", () => {
    expect(routeOf("GET", "Web%20Site/_git/site/info/refs", "?service=git-receive-pack")).toEqual({
      kind: "refs",
      repository: "Web%20Site/_git/site",
      service: "git-receive-pack",
    });
    expect(routeOf("POST", "DefaultCollection/Platform/_git/api/git-upload-pack", "")).toEqual({
      kind: "upload-pack",
      repository: "DefaultCollection/Platform/_git/api",
    });
    expect(routeOf("GET", "Platform/%2e%2e/_git/api/info/refs", "?service=git-upload-pack")).toBe(
      undefined,
    );
  });

  it("serves the host for a space in the path and refuses every other encoding before the host sees it", async () => {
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
    expect(await status(`Platform/a%41/_git/site/${refs}`)).toBe(404);
  });
});
