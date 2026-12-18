import { describe, expect, it, vi } from "vitest";
import { forgeHostIntegration, forgeIntegrationId } from "./forgeHosts";

/**
 * Whether a forge server's sign-in is here, for a first launch that may follow its first mate's
 * computer (docs/view.md, "Following along"; the review of INF-5409): read from the store's own
 * listing, never a view that opens each token-bearing file.
 */
describe("forgeHostIntegration saved", () => {
  /** A sign-in store whose sign-in file reads fail the test, listing `present`. */
  const binding = (kind: "gitlab" | "github-enterprise", present: string[] | null) =>
    forgeHostIntegration(kind, {
      signIns: {
        signedInServerHosts: () => {
          throw new Error("read sign-in files");
        },
        presentHosts: () => present,
      } as never,
      gateway: () => {
        throw new Error("asked a host");
      },
    });

  it("counts a server's sign-in file without opening it", () => {
    expect(binding("github-enterprise", ["github.example.com"]).saved?.()).toBe(true);
    expect(binding("gitlab", ["gitlab.com"]).saved?.()).toBe(true);
  });

  it("counts none only from a listing that found none of its hosts", () => {
    expect(binding("github-enterprise", []).saved?.()).toBe(false);
    // GitHub's public host is its own integration's, not a server row.
    expect(binding("github-enterprise", ["github.com"]).saved?.()).toBe(false);
    // A store that cannot be listed may hold one.
    expect(binding("gitlab", null).saved?.()).toBe(true);
  });
});

/** Issue #2446: each list of connections built the whole sign-ins view twice for every row. */
describe("forgeHostIntegration connections", () => {
  it("lists each account of its kind from one read of the sign-ins", () => {
    const signedInServerHosts = vi.fn(() => [
      { host: "ghe.corp.example", key: "ghe.corp.example", login: "mona", kind: "github" },
      { host: "git.corp.example", key: "git.corp.example", login: "octo", kind: "gitlab" },
      {
        host: "git.corp.example",
        key: "git.corp.example+0a1b2c3d4e5f6071",
        login: "work",
        kind: "gitlab",
      },
      { host: "github.com", key: "github.com", login: "octo" },
      { host: "gitlab.com", key: "gitlab.com", login: "octo", kind: "gitlab" },
    ]);
    const signIns = {
      signedInServerHosts,
      presentHosts: () => [],
      stateOf: () => "ok" as const,
      loginOf: () => "octo",
      checkNow: async () => {},
      signOut: () => {},
    };
    const gateway = () => ({
      read: async () => "",
      write: async () => "",
      readAsSeat: async () => "",
      writeAsSeat: async () => "",
    });
    const listed = (kind: "gitlab" | "github-enterprise") =>
      forgeHostIntegration(kind, { signIns, gateway })
        .connections()
        .map(({ id, name }) => ({ id, name }));

    expect(listed("gitlab")).toEqual([
      { id: forgeIntegrationId("gitlab", "git.corp.example"), name: "git.corp.example (octo)" },
      {
        id: forgeIntegrationId("gitlab", "git.corp.example+0a1b2c3d4e5f6071"),
        name: "git.corp.example (work)",
      },
      { id: "gitlab", name: "GitLab" },
    ]);
    expect(signedInServerHosts).toHaveBeenCalledTimes(1);

    signedInServerHosts.mockClear();
    expect(listed("github-enterprise")).toEqual([
      { id: forgeIntegrationId("github-enterprise", "ghe.corp.example"), name: "ghe.corp.example" },
    ]);
    expect(signedInServerHosts).toHaveBeenCalledTimes(1);
  });
});
