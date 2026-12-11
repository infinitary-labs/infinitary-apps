import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseServedInput } from "@shared/servedFrame";
import { expect, it } from "vitest";
import { fakeClockEachTest, setup, tick, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { repaired, storyFixture } from "../../../tests/helpers/savedStory";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import { IDLE_WAKE_MS, STALL_WAKE_MS } from "./idleLadder";
import { coveredNextStep, keptApprovalLine, keptNote } from "./mergeAuthorization";

fakeClockEachTest();

function capture(name: string, observation: unknown) {
  const folder = process.env.INFINITARY_HELD_MERGE_EVIDENCE;
  if (folder) writeFileSync(join(folder, `${name}.json`), JSON.stringify(observation, null, 2));
}

function awake(f: ReturnType<typeof setup>) {
  return f.session.prompts
    .flatMap((text) => parseServedInput(text) ?? [])
    .filter((segment) => segment.kind === "wake")
    .map((segment) => segment.body);
}

// INF-12216 part 2: do not tell the crew that autonomy was the captain's click.
it.each(["autonomy", "captain"] as const)(
  "names %s on both sides of a red checks hold",
  (issuer) => {
    const approval = standingApproval({ issuer });
    const crew = keptApprovalLine(approval);
    const next = coveredNextStep(approval, "checks");
    const mate = keptNote(
      "checks",
      approval.approvedHead,
      "GitHub",
      "red",
      undefined,
      undefined,
      {},
      issuer,
    );
    for (const words of [crew, mate]) {
      expect(words).toContain(
        issuer === "captain"
          ? "The captain's merge approval"
          : "Autonomy approved the merge, not the captain",
      );
      if (issuer === "autonomy") expect(words).toContain("story note held off the stack");
    }
    for (const words of [next, mate]) {
      if (issuer === "autonomy") {
        expect(words).toContain("needs_firstmate");
        expect(words).toContain("to ask first");
        expect(words).not.toContain("records the captain's override");
      } else expect(words).not.toContain("needs_firstmate");
    }
    capture(issuer, { crew, next, firstMate: mate });
    expect(coveredNextStep(approval, "batch")).toContain("no checks override passes a batch");
  },
);

const basis = standingApproval({ issuer: "autonomy" });
const target = basis.target;
const evidence =
  "The integration job failed at the service health check on both this version and untouched main.";
const shape = { autonomy_ask: true, rigor_ask: "quick" as const, kind: "fix" as const };

function project() {
  const f = setup();
  f.db
    .prepare(
      "INSERT INTO repos (id, path, name, added_at, origin, delivery) VALUES (?, ?, ?, 1, ?, 'direct-pr')",
    )
    .run(
      target.repoId,
      scratchDir("meter"),
      target.name,
      `https://${target.host}/${target.owner}/${target.name}.git`,
    );
  return f;
}

function failedStory(f: ReturnType<typeof setup>, taskId: string) {
  const record = f.tasks.get(taskId);
  if (!record) throw new Error("Missing commissioned task");
  const story = { ...storyFixture(), taskId };
  f.tasks.delivery.updateChangePresentation(taskId, () => ({ revisions: [story], receipts: [] }));
  const card = f.supervisor.cards.emitCrewmateCard(
    taskId,
    {
      title: story.title,
      body: "<p>The meter reading is corrected.</p>",
      actions: [],
      risk: { declared: story.risk },
    },
    "crew",
  );
  const head = story.head;
  const check = "Meter integration";
  const approval = {
    ...basis,
    approvedHead: head,
    target: { ...target, branch: record.branch },
    card: { ...basis.card, id: card },
    waiting: { on: "checks" as const, head, at: Date.now() },
  };
  seedDelivery(f.tasks, taskId, {
    mode: "direct-pr",
    headSha: head,
    prNumber: target.prNumber,
    ci: "red",
    ciAt: Date.now(),
    checks: { headSha: head, items: [{ name: check, state: "failure" }], absenceDeclared: false },
    ciRepair: {
      failures: [{ headSha: head, checks: [check] }],
      diagnoses: [{ headSha: head, check, evidence, classification: "baseline-blocked" }],
      repairs: [],
    },
    mergeAuthorization: approval,
  });
  return { card, head, approval };
}

// INF-12216 part 2: the held note is the same fact on a stall, without a report asking for help.
it("puts the held note and the approved head's red reading on a real idle-stall wake", async () => {
  const f = project();
  const task = seedTask(f.tasks, {
    id: "meter",
    title: "Fix the meter reading",
    repoId: target.repoId,
    branch: target.branch,
    status: "idle",
    shape,
  });
  const { card, approval } = failedStory(f, task.id);
  f.supervisor.cards.closeOut({ kind: "crewmate", taskId: task.id }, "idle");
  const now = Date.now();
  f.tasks.turns.recordRecovery(task.id, {
    rung: 1,
    count: 0,
    at: now - STALL_WAKE_MS,
    idleSince: now - IDLE_WAKE_MS,
  });
  f.supervisor.ladder.reconcileIdleTask(task.id, now);
  await tick();
  const stall = awake(f).find((line) => line.includes("has been idle"));
  expect(stall).toContain(`Its story note ${card} is held off the captain's stack.`);
  expect(stall).toContain("checks for that version are red");
  expect(stall).toContain("update_task autonomy off");
  capture("stall", { stall, held: f.supervisor.ladder.heldMerge(f.tasks.get(task.id)) });
  seedDelivery(f.tasks, task.id, { headSha: repaired });
  expect(f.supervisor.ladder.heldMerge(f.tasks.get(task.id))?.checks).toBeUndefined();
  seedDelivery(f.tasks, task.id, { mergeAuthorization: { ...approval, issuer: "captain" } });
  expect(f.supervisor.ladder.heldMerge(f.tasks.get(task.id))).toBeUndefined();
});

// Replays the two model calls from the approved recovery, not a live model's judgment.
it("replays the crewmate's report and the first mate setting the held self-merge to ask first", async () => {
  const f = project();
  const { taskId } = await f.supervisor.intake.commission({
    title: "Fix the meter reading",
    intent: { goal: "Correct the meter reading", userWords: "Fix the meter reading" },
    repoId: target.repoId,
    shape,
  });
  await tick();
  const { card, head } = failedStory(f, taskId);
  const report = f.crewSpecs[0]?.tools.find((tool) => tool.name === "report");
  if (!report) throw new Error("Missing crewmate report tool");
  await report.run({
    text: evidence,
    needs_firstmate:
      "Only the captain can decide whether to proceed with the failed integration check.",
  });
  await tick();
  expect(f.supervisor.cards.threads.stackHold(card)).toEqual({ why: "merge" });
  const heldMerge = f.supervisor.ladder.heldMerge(f.tasks.get(taskId));
  expect(heldMerge).toEqual({ issuer: "autonomy", heldNote: card, head, checks: "red" });
  const wake = awake(f).find((line) =>
    line.includes("Only the captain can decide whether to proceed"),
  );
  expect(wake).toContain(`Its story note ${card} is held off the captain's stack.`);
  expect(wake).toContain("checks for that version are red");
  expect(wake).not.toContain(`on the captain's screen: ${card}`);
  expect(wake).toContain("update_task autonomy off");
  expect(wake).toContain("same id as the usual Merge card");
  expect(f.supervisor.facts.taskAutonomy(taskId)).toBe(true);
  const reply = await toolsOf(f.specs)
    .get("update_task")
    ?.execute("ask-first", { task: taskId, autonomy: "off" });
  expect(reply?.content[0]?.text).toContain("Asks first cancels unsent merges");
  expect(f.supervisor.facts.taskAutonomy(taskId)).toBe(false);
  expect(f.supervisor.ladder.heldMerge(f.tasks.get(taskId))).toBeUndefined();
  expect(f.tasks.get(taskId)?.delivery?.ci).toBe("red");
  capture("replay", {
    wake,
    heldMerge,
    update: reply?.content[0]?.text,
    policyAfter: f.tasks.policiesOf(f.tasks.get(taskId))?.autonomy,
    approvalAfter: f.tasks.get(taskId)?.delivery?.mergeAuthorization?.status,
    checksAfter: f.tasks.get(taskId)?.delivery?.ci,
  });
  f.session.emitTurnEnd("The task now asks first.");
  f.session.resolveNextPrompt();
  await tick();
});
