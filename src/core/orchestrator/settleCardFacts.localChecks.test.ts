/**
 * A project's local checks on a merge card (issue 1822, as its maintainer
 * welcomed it: the results show with the change's other evidence, in a
 * project that lives only on the computer too; docs/project-files.md,
 * "Local checks").
 */
import type { LocalCheckRun } from "@shared/localChecks";
import type { RepoDelivery } from "@shared/repos";
import { describe, expect, it } from "vitest";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

const now = Date.parse("2026-12-30T12:00:00Z");
const OFFERED = "c0ffee1".padEnd(40, "0");
const EARLIER = "bead123".padEnd(40, "0");
const LIST = ["pnpm lint", "pnpm test"];

function run(commit: string, failAt?: number): LocalCheckRun {
  const steps = LIST.slice(0, failAt === undefined ? LIST.length : failAt + 1).map(
    (command, index) => ({
      command,
      outcome: index === failAt ? ("failed" as const) : ("passed" as const),
      exitCode: index === failAt ? 1 : 0,
      ms: 1200,
    }),
  );
  return { commit, at: now - 60_000, total: LIST.length, steps };
}

/**
 * The local checks' words on the strip of a task offering OFFERED, or
 * undefined for none. A local-only offer names its head on the card's offer
 * while its delivery records none, so that case reads the strip through the
 * offer's target, the way the app does.
 */
function localChecks(
  localChecks: LocalCheckRun[] | undefined,
  listed: string[] | undefined,
  delivery: RepoDelivery = "direct-pr",
  where: { deviceId?: string; runsIn?: string } = {},
  running?: string,
): string | undefined {
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true, now: () => now });
  seedTask(tasks, {
    id: "t1",
    title: "Keep the meter's reading",
    status: where.runsIn ? "queued" : "completed",
    repoId: "r1",
    ...(where.deviceId ? { deviceId: where.deviceId } : {}),
  });
  if (where.runsIn) {
    // Saved as the task starts: a started task keeps it, whatever its project says later.
    tasks.placement.settleRunsIn("t1", { kind: "project", runsIn: where.runsIn });
    tasks.starts.dispatch("t1", {
      workspace: { repoDir: "", worktreeDir: "", branch: "" },
      accountId: null,
      assignee: "crewmate",
    });
  }
  const localOnly = delivery === "local-only";
  seedDelivery(tasks, "t1", {
    mode: delivery,
    ...(localOnly ? {} : { headSha: OFFERED }),
    ...(localChecks ? { localChecks } : {}),
  });
  const repo = {
    id: "r1",
    name: "meter",
    fileSettings: { settings: listed ? { localChecks: listed } : {} },
  };
  const facts = new SettleFacts(
    {
      tasks,
      repos: { get: (id: string) => (id === "r1" ? repo : undefined) },
      localCheckRunning: () => running,
    } as unknown as CrewSupervisorOptions,
    { now: () => now, taskDelivery: () => delivery, reviewOpen: () => false },
  );
  const parts = (facts.strip("t1", "whole", localOnly ? { headSha: OFFERED } : undefined) ?? "")
    .split(/(?=<span class="inf-foot-(?:state|rest|ref)|<\/p>)/)
    .filter((part) => /data-(?:fact|rest)="localChecks"/.test(part));
  if (!parts.length) return undefined;
  return parts
    .join(" ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

describe("a merge card's local checks", () => {
  it("names the newest run at the offered version and the commit it ran at", () => {
    expect(localChecks([run(OFFERED, 1), run(OFFERED)], LIST)).toBe(
      "Local checks all 2 passed Run by the app at c0ffee1",
    );
  });

  it("names the command that failed and its step", () => {
    expect(localChecks([run(OFFERED, 1)], LIST, "local-only")).toBe(
      "Local checks pnpm test failed Step 2 of 2, run by the app at c0ffee1",
    );
  });

  // The captain's choice on the review of the change that runs checks in the
  // background: the card says a run is going at the version it offers, not
  // that none ran, since the crewmate may show the card mid-run.
  it("says a run is going at the offered version while it runs, whatever ran before", () => {
    expect(localChecks([run(OFFERED, 1)], LIST, "direct-pr", {}, OFFERED)).toBe(
      "Local checks running at c0ffee1",
    );
    expect(localChecks(undefined, LIST, "local-only", {}, OFFERED)).toBe(
      "Local checks running at c0ffee1",
    );
    // A run at another version leaves the offered version's own reading.
    expect(localChecks([run(OFFERED)], LIST, "direct-pr", {}, EARLIER)).toBe(
      "Local checks all 2 passed Run by the app at c0ffee1",
    );
  });

  it("says none ran at the offered version when only an earlier version's run passed", () => {
    expect(localChecks([run(EARLIER)], LIST)).toBe("Local checks not run at this version");
  });

  it("shows nothing in a project that lists no local checks and never ran any", () => {
    expect(localChecks(undefined, undefined)).toBeUndefined();
  });

  it("shows nothing when the working copy is on another computer, where the tool is never offered", () => {
    expect(localChecks(undefined, LIST, "direct-pr", { deviceId: "m2" })).toBeUndefined();
  });

  // The captain's choice on the review of issue 1822's first part: skip
  // container and virtual machine tasks for now, and say so.
  it("shows nothing when the task's commands run in a container, where the tool is never offered", () => {
    expect(localChecks(undefined, LIST, "direct-pr", { runsIn: "docker" })).toBeUndefined();
  });
});
