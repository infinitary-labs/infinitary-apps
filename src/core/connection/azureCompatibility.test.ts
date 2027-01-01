import type { IntegrationsView } from "@shared/integrations";
import { type RepoView, repoViewSchema } from "@shared/repos";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// Azure DevOps (`azure-devops-sign-in`, part 1 of the approved Azure Repos
// plan): a view from before reads the integration kinds and a project's host
// kind as closed sets, so it is never answered or pushed an Azure DevOps row,
// its chip or an `azure` host; it reads that project as plain Git instead.
const azureProject: RepoView = repoViewSchema.parse({
  id: "repo-api",
  name: "api",
  path: "/projects/api",
  setupKind: "clone",
  kind: "project",
  origin: "https://dev.azure.com/contoso/Platform/_git/api",
  host: { kind: "azure", name: "contoso.visualstudio.com" },
  delivery: "direct-pr",
  autonomy: false,
  rigor: "reviewed",
  runsOn: null,
});

const notion = {
  id: "mcp-notion",
  kind: "mcp" as const,
  name: "Notion",
  account: null,
  health: "ok" as const,
  paused: false,
  runs: "https://mcp.notion.com/mcp",
  actions: [],
};
const listed: IntegrationsView = {
  integrations: [
    notion,
    {
      id: "azure-contoso",
      kind: "azure-repos",
      name: "Azure DevOps",
      account: "Joana Silva",
      health: "ok",
      paused: false,
      actions: [],
      host: "contoso.visualstudio.com",
    },
  ],
  addable: [
    { kind: "mcp", name: "MCP server" },
    { kind: "azure-repos", name: "Azure DevOps" },
  ],
};

it("leaves Azure DevOps's row and chip out, and reads its project as plain Git, for a view without the change", async () => {
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:integrations:list") return listed;
      if (channel === "inf:repos:list") return [azureProject];
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: [] });
  const current = await connectClient(grant, { changes: ["azure-devops-sign-in"] });
  const asOlder = {
    ...listed,
    integrations: [notion],
    addable: [{ kind: "mcp", name: "MCP server" }],
  };
  expect(await older.invoke("inf:integrations:list", [])).toEqual(asOlder);
  expect(await current.invoke("inf:integrations:list", [])).toEqual(listed);
  expect(await older.invoke("inf:repos:list", [])).toEqual([
    { ...azureProject, host: { kind: "git", name: "contoso.visualstudio.com" } },
  ]);
  expect(await current.invoke("inf:repos:list", [])).toEqual([azureProject]);
  at.events.emit("inf:integrations", listed);
  expect((await older.push((push) => push.channel === "inf:integrations")).payload).toEqual(
    asOlder,
  );
  await older.close();
  await current.close();
});
