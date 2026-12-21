import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  METER_RISK,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { stageChangePresentation } from "../pi/changePresentation";
import { currentCarefulApproval } from "./carefulRepair";
import { type ChangeDelivery, createChangeDelivery } from "./changeDelivery";
import { ChangePresentations } from "./changePresentations";
import type { CrewmateSpec } from "./crewSession";

// Intent: the captain's report of a reviewed local-only task in a repository that
// lives on GitHub: its merge click records the completion offer carrying the
// repository origin, and check_change conflictRepair answered that the task has
// no pull request to check instead of recording the local repair, so the
// repaired merge card could not be shown.
//
// The change delivery is wired as homeCrew.ts and homeChangeDelivery.ts wire it,
// over real git in a project set to merge locally; no forge is ever read for
// such a task.

// Real git, not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
fakeCrewTimersEachTest();

// The local repair case chains a start, real git, a refused merge, a rebase, a
// repair declaration and a second story: 1.3 s at its fastest
// (docs/test-cohorts.md).
vi.setConfig({ testTimeout: 10_000 });

const TITLE = "The meter reads true";
const ORIGIN = "https://github.com/ben-trainer/homeless-simulator.git";
const REPAIR_RECORDED =
  "Local repair recorded for review history only. No merge permission carries. Run the local gate and show a new merge card.";
const REPAIR_REFUSED =
  "Repair declaration refused: the declaration does not identify the current local repair.";

/** A reviewed task of a project that merges locally, started on its own branch in a real working copy. */
async function localTask(withOrigin: boolean) {
  const crewmate = fakeCrewmate();
  let delivery: ChangeDelivery | undefined;
  const service = () => {
    if (!delivery) throw new Error("The change delivery is wired after the harness.");
    return delivery;
  };
  const at = setup(crewmate, {
    realWorkspace: true,
    prepareChange: (id, input) => service().publication.preparePresentation(id, input),
    openChange: (id, input) => service().publication.open(id, input),
    mergeCardSteps: (id, story) => service().mergeCard.walk(id, story),
    completionPresentation: (id, revision, selected) =>
      service().publication.completionPresentation(id, revision, selected),
    validateLocalStory: (id) => service().publication.validateLocalStory(id),
    checkChange: (id, input) => service().checkTool.checkForCrew(id, input),
    checkCi: (id) => service().checks.readForOffer(id),
  });
  // Work that merges locally reaches no forge: every ask for one is kept here.
  const forgeAsks: string[] = [];
  delivery = createChangeDelivery({
    tasks: at.tasks,
    repos: at.repos,
    forgeFor: (repo) => {
      forgeAsks.push(repo?.path ?? "none");
      throw new Error("A task that merges locally reads no forge.");
    },
    presentations: new ChangePresentations({
      tasks: at.tasks,
      mediaDir: () => scratchDir("local-conflict-media-"),
      head: (id) => service().publication.presentationHead(id),
      branch: (id) => service().publication.presentationBranch(id),
    }),
  });
  const { dir } = gitRepo("meter");
  if (withOrigin) {
    // The GitHub origin URL is rewritten to a local bare copy so the
    // dispatch fetch reads it without a network request.
    const originCopy = scratchDir("infinitary-crew-origin-");
    execFileSync("git", ["init", "--bare", "--initial-branch=main", originCopy]);
    execFileSync("git", ["-C", dir, "push", "-q", originCopy, "main:refs/heads/main"]);
    execFileSync("git", ["-C", dir, "config", `url.${originCopy}.insteadOf`, ORIGIN]);
    execFileSync("git", ["-C", dir, "remote", "add", "origin", ORIGIN]);
  }
  const { repo } = await at.repos.setup({ kind: "adopt", path: dir, name: "meter" });
  at.repos.configure(repo.id, {
    delivery: "local-only",
    rigor: "reviewed",
    ...(withOrigin ? { origin: ORIGIN } : {}),
  });
  const { taskId, started } = await at.supervisor.intake.commission({
    title: "Fix the meter",
    intent: intentOf("Fix the meter reading"),
    repoId: repo.id,
    shape: { rigor_ask: "reviewed" },
  });
  await started;
  await tick();
  // The captain's click puts the card's merge through, as with autonomy off.
  vi.spyOn(at.supervisor.facts, "taskAutonomy").mockReturnValue(false);
  const record = at.tasks.get(taskId);
  const worktree = record?.worktreeDir;
  const own = record?.branch;
  const spec = at.specs[0] as CrewmateSpec | undefined;
  if (!worktree || !own || !spec) throw new Error("The task started with no working copy.");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@l", ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_EDITOR: "true" },
    }).trim();
  const commit = (cwd: string, file: string, text: string, message: string) => {
    writeFileSync(join(cwd, file), text);
    git(cwd, "add", file);
    git(cwd, "commit", "-q", "-m", message);
    return git(cwd, "rev-parse", "HEAD");
  };
  const stage = (base: string, head: string) =>
    stageChangePresentation(
      {
        title: TITLE,
        base,
        head,
        publishable: true,
        why: ["The meter read high."],
        whatChanged: ["The meter reads the true value."],
        before: ["The meter read high."],
        after: ["The meter reads true."],
        views: [],
        noPicture: "This changes a reading, not a view.",
        checked: [{ check: "Meter test", result: "Passed." }],
        verification: ["The meter test passed."],
        risk: METER_RISK,
        requiredActions: [],
        unfinished: [],
      },
      { taskId, worktree, dir: scratchDir("local-conflict-stage-") },
    );
  const prepare = async (base: string, head: string) =>
    String(await spec.onPrepareChange?.(await stage(base, head)));
  const emitMergeCard = (revision: number) =>
    spec.onCard?.({
      id: `merge-meter-${revision}`,
      presentationRevision: revision,
      title: TITLE,
      body: "",
      requiredActions: [],
      actions: [{ id: "merge", default: true, effect: { kind: "merge", after: "close" } }],
    });
  // The task's own work, then a newer release on the project's main branch.
  const start = git(worktree, "rev-parse", "HEAD");
  const oldHead = commit(
    worktree,
    "meter.ts",
    "export const meter = 1;\n",
    "fix(meter): read true",
  );
  seedDelivery(at.tasks, taskId, {
    reviewSha: oldHead,
    reviewVerdict: "pass",
    liveValidation: noSurfaceProof(oldHead),
  });
  expect(await prepare(start, oldHead)).toContain("Prepared presentation 1");
  await emitMergeCard(1);
  await tick();
  const card = at.cards().find((entry) => entry.title === TITLE) as Card | undefined;
  if (!card) throw new Error("The first merge card was not shown.");
  const newBase = commit(dir, "meter.ts", "export const meter = 2;\n", "chore(meter): move main");
  crewmate.finishPrompt();
  await tick();
  at.supervisor.cardActions.act(card.id, "merge");
  await vi.waitFor(() => {
    expect(currentCarefulApproval(at.tasks.get(taskId))).toBeDefined();
    expect(at.tasks.timeline(taskId).some((event) => Boolean(event.data?.refused))).toBe(true);
  });
  // The branch is rebased onto the newer main, keeping the approved reading.
  let conflicted = false;
  try {
    git(worktree, "rebase", "main");
  } catch {
    conflicted = true;
  }
  expect(conflicted).toBe(true);
  writeFileSync(
    join(worktree, "meter.ts"),
    "export const meter = 1;\nexport const mainRelease = 2;\n",
  );
  git(worktree, "add", "meter.ts");
  git(worktree, "rebase", "--continue");
  const repaired = git(worktree, "rev-parse", "HEAD");
  expect(repaired).not.toBe(oldHead);
  const repair = (overrides: Partial<Record<"fromHead" | "toHead" | "newBase", string>> = {}) => ({
    conflictRepair: {
      fromHead: overrides.fromHead ?? oldHead,
      toHead: overrides.toHead ?? repaired,
      newBase: overrides.newBase ?? newBase,
      impact: "none" as const,
      changedPaths: [],
      evidence: "The rebased branch keeps the approved meter reading on the newer main.",
      validation: "The local gate passed at the repaired head.",
    },
  });
  return {
    at,
    taskId,
    start,
    newBase,
    oldHead,
    repaired,
    repair,
    prepare,
    emitMergeCard,
    forgeAsks,
  };
}

describe("check_change conflictRepair for a local-only task", () => {
  it("records the repair when the completion offer carries the repository origin, then shows the repaired merge card", async () => {
    const lab = await localTask(true);
    const { at, taskId } = lab;
    const approval = currentCarefulApproval(at.tasks.get(taskId));
    expect(approval?.target.origin).toBe(ORIGIN);

    const recorded = await (at.specs[0]?.onCheckChange?.(lab.repair()) as Promise<string>);

    expect(recorded).toBe(REPAIR_RECORDED);
    expect(currentCarefulApproval(at.tasks.get(taskId))?.repair).toMatchObject({
      fromHead: lab.oldHead,
      toHead: lab.repaired,
      impact: "none",
    });

    expect(await lab.prepare(lab.start, lab.repaired)).toContain("Prepared presentation 2");
    await lab.emitMergeCard(2);
    await tick();
    const shown = at.cards().find((entry) => entry.title === TITLE);
    expect(shown).toBeDefined();
    const offer = at.tasks
      .get(taskId)
      ?.delivery?.completionOffers?.find((item) => item.cardId === shown?.id);
    expect(offer?.headSha).toBe(lab.repaired);
    expect(offer?.presentationRevision).toBe(2);
    expect(lab.forgeAsks).toEqual([]);
  });

  it("refuses a declaration that names another head or base and keeps no repair", async () => {
    const lab = await localTask(true);
    const { at, taskId } = lab;

    const wrongHead = await (at.specs[0]?.onCheckChange?.(
      lab.repair({ toHead: lab.oldHead }),
    ) as Promise<string>);
    expect(wrongHead).toBe(REPAIR_REFUSED);
    expect(currentCarefulApproval(at.tasks.get(taskId))?.repair).toBeUndefined();

    const wrongBase = await (at.specs[0]?.onCheckChange?.(
      lab.repair({ newBase: lab.oldHead }),
    ) as Promise<string>);
    expect(wrongBase).toBe(REPAIR_REFUSED);
    expect(currentCarefulApproval(at.tasks.get(taskId))?.repair).toBeUndefined();
  });

  it("records the repair for a local-only project with no hosted origin", async () => {
    const lab = await localTask(false);
    const { at, taskId } = lab;
    const approval = currentCarefulApproval(at.tasks.get(taskId));
    expect(approval?.target.origin).toBe("");

    const recorded = await (at.specs[0]?.onCheckChange?.(lab.repair()) as Promise<string>);

    expect(recorded).toBe(REPAIR_RECORDED);
    expect(currentCarefulApproval(at.tasks.get(taskId))?.repair).toMatchObject({
      fromHead: lab.oldHead,
      toHead: lab.repaired,
      impact: "none",
    });
  });
});
