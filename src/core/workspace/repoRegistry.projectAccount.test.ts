import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ChangeTurn, duringChange } from "../storage/changeTurns";
import { RepoRegistry } from "./repoRegistry";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * A project's Account (docs/subscriptions-tab.md, "A project's Account"):
 * the account is the project's, so every repository it holds or gains reads
 * it, and a new project in a subfolder of a project that fixed one is
 * proposed the same.
 */
describe("a project's fixed account in the registry", () => {
  let db: ReturnType<typeof freshDatabase>;
  let registry: RepoRegistry;
  let fleetRoot: string;

  /** A folder under `parent`, where a person may add a new project. */
  const folder = (parent: string, name: string) => {
    const path = join(parent, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const added = async (name: string, joins?: string) => {
    const { repo } = await registry.setup({
      kind: "init",
      name,
      ...(joins ? { project: joins } : {}),
    });
    const held = registry.projectOf(repo.id);
    if (!held) throw new Error("the new repository has no project");
    return { repo, project: held };
  };

  beforeEach(() => {
    vi.stubEnv("HOME", scratchDir("infinitary-git-home-"));
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    db = freshDatabase();
    fleetRoot = realpathSync(scratchDir("infinitary-fleet-"));
    registry = new RepoRegistry(db, fleetRoot);
  });

  afterEach(() => {
    db.close();
    vi.unstubAllEnvs();
  });

  it("starts with no account fixed, fixes one and takes it back", async () => {
    const { repo, project } = await added("observatory");
    expect(project.account).toBeUndefined();
    expect(registry.setProjectAccount(project.id, "claude-b")).toEqual({
      id: project.id,
      account: "claude-b",
      was: null,
    });
    expect(registry.projectAccount(project.id)).toBe("claude-b");
    expect(registry.projectOf(repo.id)?.account).toBe("claude-b");
    expect(registry.setProjectAccount(project.id, null).was).toBe("claude-b");
    expect(registry.projectAccount(project.id)).toBeUndefined();
  });

  it("is read by a repository added to the project afterwards", async () => {
    const first = await added("observatory");
    registry.setProjectAccount(first.project.id, "claude-b");
    const second = await added("dome", first.project.key);
    expect(second.project.id).toBe(first.project.id);
    expect(second.project.account).toBe("claude-b");
  });

  it("refuses a project that does not exist", () => {
    expect(() => registry.setProjectAccount("no-such-project", "claude-b")).toThrow();
  });

  it("proposes a new project in a folder inside a project the account that project fixed", async () => {
    const { repo, project } = await added("observatory");
    registry.setProjectAccount(project.id, "claude-b");
    expect(registry.proposedAccountFor(folder(repo.path, "dome"))).toBe("claude-b");
  });

  it("proposes nothing when the project fixed none", async () => {
    const { repo } = await added("observatory");
    expect(registry.proposedAccountFor(folder(repo.path, "dome"))).toBeUndefined();
  });

  it("proposes nothing for the project's own folder or a folder beside it", async () => {
    const { repo, project } = await added("observatory");
    registry.setProjectAccount(project.id, "claude-b");
    expect(registry.proposedAccountFor(repo.path)).toBeUndefined();
    expect(registry.proposedAccountFor(folder(fleetRoot, "garden"))).toBeUndefined();
  });

  // docs/change-lines.md, "A late save never replaces a newer choice".
  it("refuses a late change's account once a newer choice is saved, and keeps the newer one", async () => {
    const { project } = await added("observatory");
    const turn = new ChangeTurn();
    turn.letGo();
    registry.setProjectAccount(project.id, "claude-b");
    expect(() =>
      duringChange(turn, () => registry.setProjectAccount(project.id, "claude-a")),
    ).toThrow();
    expect(registry.projectAccount(project.id)).toBe("claude-b");
  });

  it("lets a change that kept its line save the account", async () => {
    const { project } = await added("observatory");
    registry.setProjectAccount(project.id, "claude-b");
    duringChange(new ChangeTurn(), () => registry.setProjectAccount(project.id, "claude-a"));
    expect(registry.projectAccount(project.id)).toBe("claude-a");
  });
});
