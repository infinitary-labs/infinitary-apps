import { describe, expect, it, vi } from "vitest";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { GithubGatewayService } from "./githubGateway";

// Crewmate reads on a Gitea project must be refused in words, never routed through GitHub.
describe("the gateway on a Gitea project", () => {
  it("says the project's host has no API and never calls the GitHub account", async () => {
    const account = vi.fn(() => ({ api: {} }) as never);
    const repo = { id: "r", host: { kind: "gitea" as const, name: "gitea.example.com" } };
    const gateway = new GithubGatewayService({
      tasks: { get: () => ({ id: "t", repoId: "r" }) } as unknown as TaskService,
      repos: { get: () => repo } as unknown as RepoRegistry,
      forgeFor: () => ({ kind: "git" }) as never,
      accountForge: account,
      readChecks: async () => "",
      now: () => 1,
    });
    expect(await gateway.read("t", { method: "GET", path: "/user" })).toContain("no JSON API");
    expect(account).not.toHaveBeenCalled();
  });
});
