import { describe, expect, it } from "vitest";
import { azureRouteSpellings } from "./azureRepos";
import { forgeOf, hostOfAddress, kindOfHost } from "./forge";

// The task's intent (Azure Repos, part 1 of issue 408): every address an
// Azure Repos project is written with reads as one organization sign-in, and
// each HTTPS spelling is routed through the app's git endpoint.
const API = {
  kind: "azure",
  host: "contoso.visualstudio.com",
  owner: "Platform",
  name: "api",
};

describe("an Azure Repos address", () => {
  it("reads every HTTPS and SSH spelling as the organization's one host", () => {
    for (const origin of [
      "https://dev.azure.com/contoso/Platform/_git/api",
      "https://dev.azure.com/Contoso/Platform/_git/api",
      "https://contoso@dev.azure.com/contoso/Platform/_git/api",
      "https://contoso.visualstudio.com/Platform/_git/api",
      "https://contoso.visualstudio.com/DefaultCollection/Platform/_git/api",
      "https://contoso@contoso.visualstudio.com/DefaultCollection/Platform/_git/api",
      "https://dev.azure.com/contoso/Platform/_git/api.git",
      "https://dev.azure.com/contoso/Platform/_git/api/",
      "git@ssh.dev.azure.com:v3/contoso/Platform/api",
      "ssh://git@ssh.dev.azure.com/v3/contoso/Platform/api",
      "contoso@vs-ssh.visualstudio.com:v3/contoso/Platform/api",
    ]) {
      expect(forgeOf(origin), origin).toEqual(API);
    }
  });

  it("reads a repository named as its project, and spaces in a project's name", () => {
    expect(forgeOf("https://dev.azure.com/contoso/_git/api")).toEqual({
      ...API,
      owner: "api",
    });
    expect(forgeOf("https://dev.azure.com/contoso/Web%20Site/_git/site")).toEqual({
      ...API,
      owner: "Web Site",
      name: "site",
    });
  });

  it("names an organization alone, and reads an address with none as no host", () => {
    expect(forgeOf("https://dev.azure.com/contoso")).toEqual({
      kind: "azure",
      host: "contoso.visualstudio.com",
    });
    expect(hostOfAddress("dev.azure.com/contoso")).toBe("contoso.visualstudio.com");
    expect(hostOfAddress("https://contoso.visualstudio.com/")).toBe("contoso.visualstudio.com");
    expect(forgeOf("https://dev.azure.com/")).toEqual({ kind: "azure", host: null });
    expect(hostOfAddress("dev.azure.com")).toBeNull();
  });

  it("is Azure DevOps by its name alone, and no other host is", () => {
    expect(kindOfHost("contoso.visualstudio.com")).toBe("azure");
    expect(kindOfHost("dev.azure.com")).toBe("azure");
    expect(kindOfHost("visualstudio.com")).toBe("git");
    expect(kindOfHost("azure.example.com")).toBe("git");
    expect(forgeOf("https://git.example.com/azure/_git/api")).toMatchObject({ kind: "git" });
  });
});

describe("the addresses git routes for an organization", () => {
  it("names each way an HTTPS address is written, with and without the organization before @", () => {
    expect(azureRouteSpellings("contoso.visualstudio.com")).toEqual([
      "https://contoso.visualstudio.com/",
      "https://contoso@contoso.visualstudio.com/",
      "https://dev.azure.com/contoso/",
      "https://contoso@dev.azure.com/contoso/",
    ]);
  });

  it("names only the host for any other host", () => {
    expect(azureRouteSpellings("github.com")).toEqual(["https://github.com/"]);
  });
});
