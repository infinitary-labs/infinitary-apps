import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentationDraft } from "@shared/changePresentation";
import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it, vi } from "vitest";
import {
  adoptHere,
  api,
  commit,
  gitProject,
  model,
  placedWorldHooks,
  type Step,
  said,
  world,
} from "../../../tests/helpers/placedWorld";
import { git } from "../workspace/git";

// Intent: INF-11899's approved part I, an app change: "When a builder rebuilds a task on a
// new branch, make that branch the task's change", with "the old tip stays a named reference
// and is never deleted". INF-10458, the case it comes from, ran on a computer that runs work,
// and its review found the move left the repository's own record of the task's branch - the
// mark and the task's remote - on the old branch there, so the computer kept sending the old
// branch home. Here both sides are real: the home, the computer, and git on each.

// Integration budget (docs/test-cohorts.md, "Budgets"): real git on both sides, as
// placedWorkingCopies.test.ts, whose budget this takes.
vi.setConfig({ testTimeout: 25_000 });

// As placedWorkingCopies.test.ts: git here runs at this run's own priority, since this file
// is about a placed task's branch, not the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });

/** The publication's story, describing the rebuilt branch's one committed file. */
function rebuiltStory(base: string, head: string): ChangePresentationDraft {
  return {
    title: "feat: a blue footer",
    publishable: true,
    base,
    head,
    why: ["The website needs the requested footer."],
    whatChanged: ["Added the blue footer file."],
    before: ["The project contained its README alone."],
    after: ["The committed project includes the footer file."],
    views: [],
    noPicture: "This fixture checks unserved branch content, not a running website.",
    checked: [{ check: "Commit", result: "Git recorded the footer on the rebuilt branch." }],
    verification: ["Committed footer.html on the rebuilt branch."],
    risk: Object.fromEntries(
      RISK_DIMENSIONS.map((dimension) => [
        dimension,
        { level: "low", why: "Disposable footer content only." },
      ]),
    ) as RiskDeclaration,
    requiredActions: [],
    unfinished: [],
  };
}

const REBUILT = "inf/footer-rebuilt";

describe("a placed task whose builder rebuilt its work on a new branch", () => {
  it("moves the computer's mark of the task's branch with it each time, brings the new branch home and keeps the old one there", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    model([{ text: "Started on the footer." }]);
    await at.start("t-rb", "Make the footer blue.", repo.id);
    await expect.poll(() => home.tasks.get("t-rb")?.activity).toBe("idle");

    const work = at.folders("t-rb").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const old = await git(work, ["branch", "--show-current"]);
    writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
    const oldTip = await commit(work, "feat: a red footer");
    await git(work, ["switch", "--quiet", "-c", REBUILT, project.main]);
    writeFileSync(join(work, "footer.html"), "<footer>blue</footer>\n");
    const tip = await commit(work, "feat: a blue footer");

    // A declaration is one turn of the builder's, the working copy as it left it.
    const declared = async (branch: string) => {
      model([
        {
          tools: [
            {
              name: "check_change",
              args: { rebuild: { branch, evidence: "Rebuilt the footer." } },
            },
          ],
        },
        { text: "Declared." },
      ]);
      const before = api.requests.length;
      await home.supervisor.steer.steerCrewmate("t-rb", `Declare the rebuild on ${branch}.`);
      await expect.poll(() => api.requests.length - before).toBe(2);
      await expect.poll(() => home.tasks.get("t-rb")?.activity).toBe("idle");
      return said(api.requests[before + 1]);
    };
    // The same move asked twice reaches the computer twice: the work went back to the old
    // branch between them, so an answer kept from the first would leave the mark there.
    expect(await declared(REBUILT)).toContain(
      `Moved this task's change from ${old} to ${REBUILT}.`,
    );
    await git(work, ["switch", "--quiet", old]);
    expect(await declared(old)).toContain(`Moved this task's change from ${REBUILT} to ${old}.`);
    expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe("t-rb");
    await git(work, ["switch", "--quiet", REBUILT]);

    const steps: Step[] = [
      {
        tools: [
          {
            name: "check_change",
            args: { rebuild: { branch: REBUILT, evidence: "Rebuilt the footer on main." } },
          },
        ],
      },
      { tools: [{ name: "prepare_change", args: { story: rebuiltStory(project.main, tip) } }] },
      { tools: [{ name: "open_change", args: { title: "feat: a blue footer", presentation: 1 } }] },
      { text: "Moved and opened." },
    ];
    model(steps);
    const asked = api.requests.length;
    await home.supervisor.steer.steerCrewmate("t-rb", "Declare the rebuild and open the change.");
    await expect.poll(() => api.requests.length - asked).toBe(steps.length);
    await expect.poll(() => home.tasks.get("t-rb")?.activity).toBe("idle");

    expect(said(api.requests[asked + 1])).toContain(
      `Moved this task's change from ${old} to ${REBUILT}.`,
    );
    expect(home.tasks.get("t-rb")?.branch).toBe(REBUILT);
    // The computer's own record of the task's branch moved with the task's: what its
    // bundles home, moves, remade copies and close read as the task's branch.
    expect(await git(clone, ["config", "--get", `branch.${REBUILT}.infinitaryTask`])).toBe("t-rb");
    await expect(git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).rejects.toThrow();
    // The rebuilt branch, not the old one, came home and went up under its own name.
    expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
    expect(await git(project.origin, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
    expect(said(api.requests[asked + 3])).toContain(`Opened the pushed branch ${REBUILT}`);

    // Closing the task removes its branch there, the rebuilt one; the old one stays, unmarked.
    await home.supervisor.sessions.interruptCrewmate("t-rb", "cancel");
    await expect.poll(() => home.tasks.get("t-rb")?.workspaceState).toBe("removed");
    await expect.poll(() => git(clone, ["branch", "--list", REBUILT])).toBe("");
    expect(await git(clone, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
  });
});
