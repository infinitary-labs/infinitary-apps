/**
 * INF-8232's plan, part 3: Settings -> Integrations lists "one line per
 * project whose heard directions pass writes, plus one for Everywhere". Only
 * the captain's own directions heard from them count, as a crewmate is
 * served them (`keptYeses`); a First mate only one, an unheard one and a
 * retired one let no write go.
 */
import { openInMemoryDatabase } from "@core/storage/db";
import { repoProjectId } from "@core/storage/projectStore";
import { seedProject } from "@core/workspace/seedProject";
import { describe, expect, it } from "vitest";
import { projectKnowledge } from "../../../tests/helpers/projectKnowledge";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { directionYeses } from "./directionYeses";

const METER = { id: "repo-1", name: "meter", path: "/projects/meter" };
const LAMP = { id: "repo-2", name: "lamp", path: "/projects/lamp" };

describe("the directions Settings lists as letting a write go", () => {
  it("counts each project's heard directions, then Everywhere's, and nothing else", () => {
    const projects = [METER, LAMP];
    const knowledge = new KnowledgeService({
      projects: { get: (id) => projects.find((one) => one.id === id), list: () => projects },
    });
    const add = (id: string, scope: string, heard: boolean) =>
      knowledge.directions.change({
        op: "add",
        id,
        scope,
        text: `Reply on issues in ${scope} once a fix merged.`,
        reason: "The captain said so in their own words.",
        ...(heard ? { heard: { from: "turn" as const } } : {}),
      });
    add("meter-replies", METER.id, true);
    add("meter-labels", METER.id, true);
    add("lamp-unheard", LAMP.id, false);
    add("everywhere-runs", "everywhere", true);
    add("private", "captain", true);
    add("meter-retired", METER.id, true);
    knowledge.directions.change({ op: "retire", id: "meter-retired", reason: "Done with it." });

    expect(directionYeses(knowledge.directions)).toEqual([
      { scope: METER.id, name: "meter", count: 2 },
      { scope: "everywhere", name: "", count: 1 },
    ]);
  });

  // Issue #1480: a heard direction saved for a whole project is served to its
  // crews as a yes, so Settings lists it under the project's name, marked as
  // the whole project's since a project is named after one of its repositories.
  it("lists a heard direction saved for a whole project apart from its same-named repository", () => {
    const db = openInMemoryDatabase();
    seedProject(db, { id: "repo-harbor", name: "harbor", key: "HAR", path: "/work/harbor" });
    seedProject(db, {
      id: "repo-tide",
      name: "tide",
      path: "/work/tide",
      project: repoProjectId("repo-harbor"),
    });
    const { knowledge } = projectKnowledge(db, "/work");
    knowledge.directions.change({
      op: "add",
      id: "harbor-replies",
      scope: "HAR",
      except: ["tide"],
      text: "Reply on issues once a fix merged.",
      reason: "The captain said so in their own words.",
      heard: { from: "turn" },
    });

    knowledge.directions.change({
      op: "add",
      id: "harbor-labels",
      scope: "repo-harbor",
      text: "Label each issue before replying.",
      reason: "The captain said so in their own words.",
      heard: { from: "turn" },
    });

    expect(directionYeses(knowledge.directions)).toEqual([
      { scope: "repo-harbor", name: "harbor", count: 1 },
      { scope: repoProjectId("repo-harbor"), name: "harbor", whole: true, count: 1 },
    ]);
  });
});
