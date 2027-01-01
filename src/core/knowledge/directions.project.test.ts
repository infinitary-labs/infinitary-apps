import { type AppDatabase, openInMemoryDatabase } from "@core/storage/db";
import { type ProjectStore, repoProjectId } from "@core/storage/projectStore";
import { seedProject } from "@core/workspace/seedProject";
import type { KnowledgeDirectionChange } from "@shared/knowledge";
import { describe, expect, it } from "vitest";
import { projectKnowledge } from "../../../tests/helpers/projectKnowledge";
import type { KnowledgeActor } from "./access";
import { renderDirections } from "./directions";
import type { KnowledgeService } from "./knowledgeService";

/**
 * Issue #1480: a standing direction saved for a whole project of several
 * repositories, by the project's task key or id, with chosen repositories
 * left out. The projects are real rows in the app's own database, read
 * through the same project reads the home hands Knowledge.
 */

const HARBOR = { id: "repo-harbor", name: "harbor", key: "HAR" };
const WEBSITE = { id: "repo-website", name: "website" };
const TIDE = { id: "repo-tide", name: "tide" };
const DOCK = { id: "repo-dock", name: "dock", key: "DOCK" };
const HARBOR_PROJECT = repoProjectId(HARBOR.id);
const DOCK_PROJECT = repoProjectId(DOCK.id);

/** Harbor's project holds harbor, website and tide; dock is a project of its own. */
function fixture() {
  const db = openInMemoryDatabase();
  seedProject(db, { ...HARBOR, path: "/work/harbor", addedAt: 1 });
  seedProject(db, { ...WEBSITE, path: "/work/website", project: HARBOR_PROJECT, addedAt: 2 });
  seedProject(db, { ...TIDE, path: "/work/tide", project: HARBOR_PROJECT, addedAt: 3 });
  seedProject(db, { ...DOCK, path: "/work/dock", addedAt: 4 });
  const { knowledge, store: projects } = projectKnowledge(db, "/work");
  return { db, projects, knowledge };
}

const FIRSTMATE: KnowledgeActor = { kind: "firstmate", origin: "agent", canCreate: false };
const crewOn = (repoId: string): KnowledgeActor => ({ kind: "crewmate", taskId: "t1", repoId });

const NO_SELF_MERGE = "Never merge a pull request on your own; the captain merges.";
const REWORDED = "Never merge on your own; the captain merges every pull request.";
const ADD: Extract<KnowledgeDirectionChange, { op: "add" }> = {
  op: "add",
  id: "no-self-merge",
  scope: "HAR",
  text: NO_SELF_MERGE,
  reason: "The captain asked.",
};

const crewReads = (knowledge: KnowledgeService, repoId: string) =>
  knowledge.directions.standing(crewOn(repoId)).map((row) => row.id);

const appFollows = (knowledge: KnowledgeService, repoId: string) =>
  knowledge.directions.applying(repoId).map((row) => row.id);

const revise = (
  knowledge: KnowledgeService,
  change: Omit<Extract<KnowledgeDirectionChange, { op: "revise" }>, "op" | "id" | "text"> & {
    text?: string;
  },
) =>
  knowledge.directions.change({
    op: "revise",
    id: "no-self-merge",
    text: NO_SELF_MERGE,
    ...change,
  });

function combineDockIntoHarbor(db: AppDatabase, projects: ProjectStore) {
  db.transaction(() => {
    projects.moveRepositories([DOCK.id], HARBOR_PROJECT);
    projects.archiveIfEmpty(DOCK_PROJECT, HARBOR_PROJECT);
  })();
}

describe("a direction for a whole project", () => {
  it("is saved by the project's task key or id and reaches every repository in it, and no other", () => {
    const { knowledge } = fixture();
    const byKey = knowledge.directions.change({ ...ADD, scope: "har" });
    expect(byKey.direction).toMatchObject({ scope: HARBOR_PROJECT, scopeName: "harbor" });
    knowledge.directions.change({ ...ADD, id: "careful", scope: HARBOR_PROJECT });
    // Saves in one millisecond list by id, so their order is no fact of this test.
    for (const repo of [HARBOR, WEBSITE, TIDE])
      expect(crewReads(knowledge, repo.id).sort()).toEqual(["careful", "no-self-merge"]);
    expect(crewReads(knowledge, DOCK.id)).toEqual([]);
    expect(appFollows(knowledge, DOCK.id)).toEqual([]);
  });

  it("refuses a key or id no project has, as before, and saves nothing", () => {
    const { knowledge } = fixture();
    expect(() => knowledge.directions.change({ ...ADD, scope: "REEF" })).toThrow(
      "This project is not available.",
    );
    expect(knowledge.directions.standing(FIRSTMATE)).toEqual([]);
  });

  it("follows its project when that project is combined into another", () => {
    const { db, projects, knowledge } = fixture();
    knowledge.directions.change({ ...ADD, id: "dock-journeys", scope: "DOCK" });
    combineDockIntoHarbor(db, projects);
    expect(crewReads(knowledge, HARBOR.id)).toEqual(["dock-journeys"]);
    expect(crewReads(knowledge, DOCK.id)).toEqual(["dock-journeys"]);
    const [row] = knowledge.directions.standing(FIRSTMATE);
    expect(row?.scopeName).toBe("harbor");
  });
});

describe("a project's direction that leaves repositories out", () => {
  const leaveOutWebsite = { ...ADD, except: ["website"] };

  it("is never served to a left-out repository's crew or followed by the app there", () => {
    const { knowledge } = fixture();
    const saved = knowledge.directions.change(leaveOutWebsite);
    expect(saved.direction.except).toEqual([{ id: WEBSITE.id, name: "website" }]);
    expect(crewReads(knowledge, WEBSITE.id)).toEqual([]);
    expect(appFollows(knowledge, WEBSITE.id)).toEqual([]);
    expect(crewReads(knowledge, HARBOR.id)).toEqual(["no-self-merge"]);
    expect(crewReads(knowledge, TIDE.id)).toEqual(["no-self-merge"]);
    expect(appFollows(knowledge, TIDE.id)).toEqual(["no-self-merge"]);
  });

  it("names the left-out repositories to the first mate", () => {
    const { knowledge } = fixture();
    knowledge.directions.change({ ...leaveOutWebsite, except: ["website", TIDE.id] });
    const served = (renderDirections(knowledge.directions.standing(FIRSTMATE)) ?? "")
      .split("\n")
      .slice(1)
      .map((line) => JSON.parse(line));
    expect(served).toEqual([
      expect.objectContaining({
        id: "d:no-self-merge",
        scope: HARBOR_PROJECT,
        project: "harbor",
        except: "website, tide",
      }),
    ]);
  });

  it("leaves a repository out of a direction saved for one of its project's repositories too", () => {
    const { knowledge } = fixture();
    knowledge.directions.change({ ...leaveOutWebsite, scope: TIDE.id });
    expect(crewReads(knowledge, HARBOR.id)).toEqual(["no-self-merge"]);
    expect(crewReads(knowledge, WEBSITE.id)).toEqual([]);
  });

  it("refuses a repository outside the project, a reserved scope and leaving every repository out", () => {
    const { knowledge } = fixture();
    const saving = (change: Partial<typeof leaveOutWebsite>) => () =>
      knowledge.directions.change({ ...leaveOutWebsite, ...change });
    expect(saving({ except: ["dock"] })).toThrow(
      `"dock" is not a repository of harbor. except takes its repositories by id or name: harbor (${HARBOR.id}), website (${WEBSITE.id}), tide (${TIDE.id}). Nothing was saved.`,
    );
    for (const scope of ["everywhere", "captain"])
      expect(saving({ scope })).toThrow(
        "except leaves repositories out of one project's direction",
      );
    expect(saving({ except: ["harbor", "website", "tide"] })).toThrow(
      "except leaves every repository of harbor out, so no crewmate would read it.",
    );
    expect(knowledge.directions.standing(FIRSTMATE)).toEqual([]);
  });

  // #1480: a direction always reaches the repository it is saved for, so
  // leaving that one out, which would read "website, except website", is
  // refused, and a revise onto a left-out repository reaches it.
  it("refuses leaving out the repository it is saved for, and a revise onto a left-out repository takes it off the list", () => {
    const { knowledge } = fixture();
    expect(() => knowledge.directions.change({ ...leaveOutWebsite, scope: WEBSITE.id })).toThrow(
      'd:no-self-merge: the direction is saved for website itself, so it cannot leave website out. To reach the rest of its project but not website, save it for the project by its task key or id with except ["website"]; or drop website from except. Nothing was saved.',
    );
    expect(knowledge.directions.standing(FIRSTMATE)).toEqual([]);

    knowledge.directions.change({ ...leaveOutWebsite, except: ["website", "tide"] });
    const moved = revise(knowledge, { scope: WEBSITE.id, reason: "Saved for the website." });
    expect(moved.direction.except).toEqual([{ id: TIDE.id, name: "tide" }]);
    expect(crewReads(knowledge, WEBSITE.id)).toEqual(["no-self-merge"]);
    expect(crewReads(knowledge, HARBOR.id)).toEqual(["no-self-merge"]);
    expect(crewReads(knowledge, TIDE.id)).toEqual([]);

    revise(knowledge, { scope: TIDE.id, reason: "Saved for tide." });
    expect(crewReads(knowledge, TIDE.id)).toEqual(["no-self-merge"]);
    expect(crewReads(knowledge, WEBSITE.id)).toEqual(["no-self-merge"]);
    const read = knowledge.directions.read({ id: "no-self-merge" });
    expect(read.state === "ready" && read.direction.except).toBeUndefined();
  });

  it("keeps the list on a revise in the same project, clears it with null, and drops it on a move", () => {
    const { knowledge } = fixture();
    knowledge.directions.change(leaveOutWebsite);
    revise(knowledge, { text: REWORDED, reason: "Reworded." });
    expect(crewReads(knowledge, WEBSITE.id)).toEqual([]);
    revise(knowledge, { except: null, reason: "The captain wants the website covered too." });
    expect(crewReads(knowledge, WEBSITE.id)).toEqual(["no-self-merge"]);
    revise(knowledge, { except: ["website"], reason: "Back to every repository but the website." });
    revise(knowledge, { scope: "DOCK", reason: "Moved to dock." });
    expect(crewReads(knowledge, DOCK.id)).toEqual(["no-self-merge"]);
    expect(crewReads(knowledge, WEBSITE.id)).toEqual([]);
    const read = knowledge.directions.read({ id: "no-self-merge" });
    expect(
      read.state === "ready" &&
        read.direction.history.map(({ revision, scope, except }) => ({ revision, scope, except })),
    ).toEqual([
      { revision: 5, scope: DOCK_PROJECT, except: undefined },
      { revision: 4, scope: HARBOR_PROJECT, except: [WEBSITE.id] },
      { revision: 3, scope: HARBOR_PROJECT, except: undefined },
      { revision: 2, scope: HARBOR_PROJECT, except: [WEBSITE.id] },
      { revision: 1, scope: HARBOR_PROJECT, except: [WEBSITE.id] },
    ]);
  });

  it("keeps the rest of the list on a revise after one left-out repository leaves the project", () => {
    const { knowledge, projects } = fixture();
    knowledge.directions.change({ ...leaveOutWebsite, except: ["website", "tide"] });
    projects.moveRepositories([TIDE.id], DOCK_PROJECT);
    revise(knowledge, { text: REWORDED, reason: "Reworded." });
    expect(crewReads(knowledge, WEBSITE.id)).toEqual([]);
    expect(crewReads(knowledge, HARBOR.id)).toEqual(["no-self-merge"]);
    const read = knowledge.directions.read({ id: "no-self-merge" });
    expect(read.state === "ready" && read.direction.history[0]?.except).toEqual([WEBSITE.id]);
  });

  it("lists under each repository it reaches in the browser's project filter and its counts", () => {
    const { knowledge } = fixture();
    knowledge.directions.change(leaveOutWebsite);
    const listed = (scope: string) => {
      const page = knowledge.directions.page({ scope });
      return page.state === "ready" ? page.rows.map((row) => row.id) : page.state;
    };
    expect(listed(HARBOR.id)).toEqual(["no-self-merge"]);
    expect(listed(TIDE.id)).toEqual(["no-self-merge"]);
    expect(listed(WEBSITE.id)).toEqual([]);
    expect(listed(DOCK.id)).toEqual([]);
    const counted = knowledge.window.collections();
    expect(
      counted.state === "ready" &&
        counted.collections.map(({ scope, directions }) => [scope, directions]),
    ).toEqual([
      ["captain", 0],
      [DOCK.id, 0],
      [HARBOR.id, 1],
      [TIDE.id, 1],
      [WEBSITE.id, 0],
    ]);
  });
});
