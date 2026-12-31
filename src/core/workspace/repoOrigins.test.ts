import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RepoRegistry } from "./repoRegistry";
import { seedProject } from "./seedProject";

// Azure Repos, issue 408 part 1: the git route writes each project's address as
// written, so it reads the origin of every project on the list, and of a clone
// under way, whose row does not exist yet.
it("lists the origin of each project and of each clone under way, and nothing for a local project", async () => {
  const db = freshDatabase();
  seedProject(db, {
    id: "repo-api",
    name: "api",
    path: "/projects/api",
    origin: "https://dev.azure.com/Contoso/Platform/_git/api",
  });
  seedProject(db, { id: "repo-notes", name: "notes", path: "/projects/notes", origin: null });
  const registry = new RepoRegistry(db, scratchDir("infinitary-fleet-"));
  expect(registry.accounts.origins()).toEqual(["https://dev.azure.com/Contoso/Platform/_git/api"]);

  const origin = "https://dev.azure.com/Fabrikam/Web/_git/site";
  let during: string[] = [];
  // RepoRegistry.clone holds its clone's origin here until the row exists.
  await registry["accounts"].whileCloning(origin, undefined, async () => {
    during = registry.accounts.origins();
  });
  expect(during).toEqual(["https://dev.azure.com/Contoso/Platform/_git/api", origin]);
  expect(registry.accounts.origins()).toEqual(["https://dev.azure.com/Contoso/Platform/_git/api"]);
});

// Saved-data safety (issue 408 part 1, review finding R4): a build from before
// Azure Repos reads the saved kind against a closed set, so the row stores plain Git.
it("stores an Azure Repos project as plain Git and reads Azure from its address", () => {
  const db = freshDatabase();
  seedProject(db, {
    id: "repo-api",
    name: "api",
    path: "/projects/api",
    origin: "https://dev.azure.com/Contoso/Platform/_git/api",
  });
  const registry = new RepoRegistry(db, scratchDir("infinitary-fleet-"));
  const saved = db.prepare("SELECT forge_kind, forge_host FROM repos WHERE id = ?").get("repo-api");
  expect(saved).toEqual({ forge_kind: "git", forge_host: "contoso.visualstudio.com" });
  expect(registry.get("repo-api")?.host).toEqual({
    kind: "azure",
    name: "contoso.visualstudio.com",
  });
  expect(registry.stampKnownHosts([])).toBe(0);
  const after = db.prepare("SELECT forge_kind FROM repos WHERE id = ?").get("repo-api");
  expect(after).toEqual({ forge_kind: "git" });
});
