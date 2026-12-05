import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptedValidation } from "@shared/liveValidation";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { crewmateCardPicturesDir } from "../paths";
import { keepValidationEvidence } from "../pi/validationEvidence";
import { validationCodeClearance } from "../tasks/liveValidation";

fakeCrewTimersEachTest();

describe("Independent review at a new commit with earlier live evidence", () => {
  it.each(["fail", "pass"] as const)(
    "records a judgment when the earlier run was %s",
    async (result) => {
      const repo = gitRepo();
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const { supervisor, tasks, repos, workspace, paths, specs, db } = setup(builder, {
        crewmates: [reviewer],
      });
      try {
        const git = (...args: string[]) =>
          execFileSync("git", ["-C", repo.dir, ...args], { encoding: "utf8" }).trim();
        const commit = (file: string, contents: string, message: string) => {
          writeFileSync(join(repo.dir, file), contents);
          git("add", file);
          git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", message);
          return git("rev-parse", "HEAD");
        };
        const base = git("rev-parse", "HEAD");
        const entry = (check: "isFile" | "isDirectory") =>
          `const { statSync } = require('node:fs');\nconsole.log(statSync(process.argv[2]).${check}() ? 'Project opened' : 'Project picker stayed open');\n`;
        const prior = commit(
          "entry.cjs",
          entry(result === "pass" ? "isDirectory" : "isFile"),
          "Add project entry",
        );
        vi.mocked(workspace.branchHead).mockImplementation(async () => git("rev-parse", "HEAD"));
        vi.mocked(workspace.filesTree).mockImplementation(async (_dir, head) =>
          git("rev-parse", `${head}^{tree}`),
        );
        vi.mocked(workspace.reviewChangeReading).mockImplementation(async (_dir, head) =>
          git("diff", base, head),
        );
        vi.mocked(workspace.reviewChangedFiles).mockImplementation(async (_dir, head) =>
          git("diff", "--name-only", base, head).split("\n"),
        );
        const { repo: view } = await repos.setup({
          kind: "adopt",
          path: repo.dir,
          name: repo.name,
        });
        repos.configure(view.id, { delivery: "local-only" });
        const words = "Open an existing project instead of leaving me in the picker.";
        const { taskId } = await supervisor.intake.commission({
          title: "Open an existing project",
          intent: intentOf(words),
          repoId: view.id,
        });
        await tick();
        const scenario = "project-entry";
        const reportRun = specs[0]?.onReport;
        assert.ok(reportRun);
        await reportRun("Planned the project entry check.", undefined, {
          validation: {
            kind: "plan",
            previousRevision: 0,
            reason: words,
            scenarios: [
              {
                id: scenario,
                source: words,
                importance: "required",
                action: "Open the existing project.",
                expected: "Project opened",
                adverse: "The picker stays open.",
                environment: "Project entry fixture",
                signal: "The entry command's output",
                boundary: "Project entry",
              },
            ],
          },
        });
        const actual = execFileSync(process.execPath, [join(repo.dir, "entry.cjs"), repo.dir], {
          encoding: "utf8",
        }).trim();
        writeFileSync(join(repo.dir, "entry.log"), actual);
        const verdict = result === "pass" ? "go" : "no-go";
        const run = await keepValidationEvidence(
          {
            kind: "run",
            id: "open-existing-project",
            head: prior,
            scenarioRevision: 1,
            completion: "complete",
            verdict,
            reason: actual,
            observations: [
              {
                scenario,
                result: actual === "Project opened" ? "pass" : "fail",
                live: true,
                actual,
                evidence: ["entry-log"],
                standIns: [],
                unproven: [],
                attempted: [],
              },
            ],
            evidence: [
              { id: "entry-log", path: "entry.log", description: "Project entry command output" },
            ],
          },
          { taskId, worktree: repo.dir, dir: crewmateCardPicturesDir(paths, taskId) },
        );
        await reportRun("Recorded the project entry command output.", undefined, {
          validation: run,
        });
        await reportTurn(builder, taskId, "Recorded the project entry command output.");
        const live = () => tasks.get(taskId)?.delivery?.liveValidation;
        const priorRuns = live()?.runs;
        const head =
          result === "fail"
            ? commit("entry.cjs", entry("isDirectory"), "Open the project from the picker")
            : commit(
                "README.md",
                "Open an existing project with the entry command.\n",
                "Document project entry",
              );
        const { taskId: reviewId } = await supervisor.intake.commission({
          title: "Review project entry",
          intent: intentOf(words),
          shape: { review_of: taskId },
        });
        await tick();
        const brief = reviewer.promptCalls.join("\n");
        const priorRun = priorRuns?.[0];
        assert.ok(priorRun);
        const priorRevision = priorRun.revision;
        const review = {
          kind: "review" as const,
          head,
          code: "clear" as const,
          effects: [],
          revision: result === "fail" ? 0 : priorRevision,
          verdict: result === "fail" ? ("inconclusive" as const) : verdict,
          coverage: result === "fail" ? ("missing" as const) : ("complete" as const),
          omitted: result === "fail" ? [scenario] : [],
          coverageReason:
            result === "fail" ? "The entry command changed." : "Only the README changed.",
          reason:
            result === "fail"
              ? "The latest commit has no project entry run."
              : "The same entry command still prints Project opened.",
        };
        const reportReview = specs[1]?.onReport;
        assert.ok(reportReview);
        const receipt = await reportReview("The project entry code has no blockers.", undefined, {
          validation: review,
        });
        await reportTurn(reviewer, reviewId, "The project entry code has no blockers.");
        expect(receipt).toContain(`Validation recorded at evidence revision ${review.revision}.`);
        expect(live()?.runs).toEqual(priorRuns);
        expect(live()?.reviews.at(-1)).toMatchObject(review);
        expect(validationCodeClearance(live(), head)).toMatchObject({
          code: "clear",
          revision: review.revision,
        });
        expect(acceptedValidation(live(), head).ready).toBe(result === "pass");
        if (result === "fail") {
          const assigned = brief.match(/^Assigned live-validation record: (.+)$/m)?.[1];
          assert.ok(assigned);
          expect(JSON.parse(assigned).runs).toEqual([]);
        }
      } finally {
        db.close();
        repo.dispose();
      }
    },
  );
});
