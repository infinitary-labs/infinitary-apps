import { countedAs, nowGroupOf, workingRestOf } from "@shared/nowPanel";
import { taskStatusOf } from "@shared/taskPresentation";
import { presentProjects } from "@shared/taskWaiting";
import { describe, expect, it } from "vitest";
import { taskProtocolFixture } from "../../../tests/helpers/taskProtocol";
import { seedTask } from "./seedTask";

/**
 * A step only the captain can do whose card waits on open crew work (the
 * captain: "the fact that they are awaiting crew work to finish and not
 * waiting on me is very misleading" and "there's a category called 'waiting
 * on others' - wouldn't they belong there?"). The record's own producers
 * file the step and its prerequisite, and the board reads it as the Tasks
 * panel, the top bar and the project counts do.
 */
describe("a captain step that waits on open crew work", () => {
  function declared() {
    const f = taskProtocolFixture();
    const build = seedTask(f.tasks, {
      id: "build",
      title: "Build the accounts release",
      status: "queued",
      repoId: "r1",
    });
    seedTask(f.tasks, {
      id: "source",
      title: "Turn on accounts",
      status: "completed",
      repoId: "r1",
    });
    f.tasks.delivery.declareRequiredActions(
      "source",
      {
        cardId: "card-source",
        offerId: "offer-1",
        actions: [
          {
            id: "submit",
            target: "App Store Connect",
            title: "Press Submit for Review on the accounts build",
            consequence: "The build stays unreleased.",
            instructions: ["Press Submit for Review."],
            criterion: "The build reads Waiting for Review.",
            prerequisites: [build.id],
            completion: { kind: "manual", label: "Submitted" },
          },
        ],
      },
      true,
    );
    const stepId = f.tasks.listOpen().find((row) => row.delivery?.captainAction)?.id;
    if (!stepId) throw new Error("The required action filed no step");
    const read = () => {
      const board = f.protocol.board();
      const step = board.tasks.find((task) => task.id === stepId);
      if (!step) throw new Error("The board lists no step");
      const waitingOnYou = (projects: typeof board.projects) =>
        projects.find((project) => project.id === step.projectId)?.counts.waitingOnYou;
      return {
        step,
        counted: waitingOnYou(f.protocol.projects()),
        presented: waitingOnYou(presentProjects(board.projects, board.tasks)),
      };
    };
    return { f, build, read };
  }

  it("lists under waiting on others and counts nowhere while its prerequisite is open", () => {
    const { build, read } = declared();
    const { step, counted, presented } = read();
    expect(step.blockedBy).toEqual([build.key]);
    expect(nowGroupOf(step)).toBe("working");
    expect(workingRestOf(step)).toBe("others");
    expect(countedAs(step)).toBeNull();
    expect(counted).toBe(0);
    expect(presented).toBe(0);
    const reading = taskStatusOf(step);
    expect([reading.word, reading.reason, reading.waitsOn]).toEqual([
      "Idle",
      `Waiting on ${build.key}`,
      [build.key],
    ]);
  });

  it("waits on the captain once its prerequisite closes", () => {
    const { f, build, read } = declared();
    f.tasks.close(build.id, { status: "done", reason: "merged", actor: "host" });
    const { step, counted, presented } = read();
    expect(step.blockedBy).toEqual([]);
    expect(nowGroupOf(step)).toBe("waiting");
    expect(workingRestOf(step)).toBeNull();
    expect(countedAs(step)).toBe("waiting");
    expect(counted).toBe(1);
    expect(presented).toBe(1);
    expect(taskStatusOf(step).word).toBe("Waiting on you");
  });
});
