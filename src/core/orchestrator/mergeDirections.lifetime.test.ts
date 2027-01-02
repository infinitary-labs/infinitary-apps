import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EMPTY_BATCH_RECORD } from "@shared/batches";
import type { MergeReview } from "@shared/mergeReview";
import { expect, it, vi } from "vitest";
import { fakeCrewmate, METER_RISK, setup } from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { forAuthor } from "../../../tests/helpers/mergeAuthor";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { combine } from "../batches/combine";
import { combined, toldRebuild } from "../batches/line";
import { homeCopiesOf } from "../computers/computers";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { APP_GIT_IDENTITY } from "../workspace/git";
import { MergeDirections } from "./mergeDirections";

vi.mock("../utilityQos", async (original) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(original),
);
vi.setConfig({ testTimeout: 10_000 });

// The approved merge-offer rule: only metadata reaches the question, and an offered yes cannot survive a new head, direction revision or disabled use.
it("reads committed file counts, keeps the answer in the ledger and invalidates only its authority", async () => {
  const h = setup(fakeCrewmate(), { realWorkspace: true });
  const repo = gitRepo();
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo.dir, ...APP_GIT_IDENTITY, ...args], {
        encoding: "utf8",
      }).trim();
    const branch = "fix/meter";
    git("switch", "-c", branch);
    writeFileSync(join(repo.dir, "units.ts"), "export const unit = 'kWh';\n");
    git("add", "units.ts");
    git("commit", "-m", "Show the meter unit");
    const practice = git("rev-parse", "HEAD");
    const line = "export const initialMeterReading = 0;";
    writeFileSync(join(repo.dir, "meter.ts"), `${line}\n`);
    git("add", "meter.ts");
    git("commit", "-m", "fix: show the initial meter reading");
    const head = git("rev-parse", "HEAD");
    git("switch", "main");
    const project = (await h.repos.setup({ kind: "adopt", path: repo.dir, name: "meter" })).repo;
    h.repos.configure(project.id, {
      delivery: "queue-pr",
      origin: "https://github.com/sample/meter.git",
    });
    const task = seedTask(h.tasks, {
      id: "meter-reading",
      title: "Show the initial reading",
      status: "running",
      repoDir: repo.dir,
      repoId: project.id,
      branch,
    });
    h.tasks.delivery.recordChangeEvidence(task.id, { headSha: head });
    const record = () => h.tasks.get(task.id)!;
    const ledger = new DecisionStore(h.db);
    const d: MergeDirection = {
      id: "d-meter",
      text: "Merge changes limited to meter.ts.",
      revision: 1,
      origin: "captain-turn",
      heard: { from: "turn" },
      scope: project.id,
    };
    let applicable = [d];
    const owner = new MergeDirections(
      { ...h, copiesOf: () => homeCopiesOf(h.tasks, h.realWorkspace!) },
      {
        ledger,
        words: () => "Show the initial reading.",
        directions: () => applicable,
        models: {
          allowsUse: () => true,
          switchMark: () => 0,
          decide: async () => {
            throw new Error("No decision model at an offer");
          },
        },
      },
    );
    const fork: MergeReview = {
      id: "outside-meter",
      kind: "github",
      host: "github.com",
      owner: "sample",
      name: "meter",
      number: 57,
      headSha: head,
      headRepo: "contributor/meter",
      branch,
      base: "main",
      method: "squash",
      title: "Show the initial reading",
      at: 1,
    };
    const own = record().delivery!;
    seedDelivery(h.tasks, task.id, { ...own, mergeReviews: [fork], checkTarget: fork });
    const card = { title: "Meter reading", body: "<p>Shows the initial reading.</p>" };
    for (const id of [undefined, fork.id])
      expect.soft(await owner.offer(record(), id, card)).toBeUndefined();
    seedDelivery(h.tasks, task.id, { ...own, mergeReviews: [], checkTarget: undefined });
    const initial = await forAuthor(owner, record(), card);
    expect(initial.facts.files).toEqual([
      { path: "meter.ts", status: "A", added: 1, deleted: 0 },
      { path: "units.ts", status: "A", added: 1, deleted: 0 },
    ]);
    h.repos.recordBatch(project.id, {
      ...EMPTY_BATCH_RECORD,
      rebuilds: [
        {
          taskId: task.id,
          head: git("rev-parse", "main"),
          on: practice,
          branch: "infinitary/practice/meter-units",
          practice: true,
          members: [{ taskId: "meter-units", head: practice }],
          at: 1,
        },
      ],
    });
    const offered = await forAuthor(owner, record(), card);
    const receipt = await owner.offer(
      record(),
      undefined,
      card,
      METER_RISK,
      offered.yes("d:d-meter"),
    );
    expect(offered.facts.files).toEqual([{ path: "meter.ts", status: "A", added: 1, deleted: 0 }]);
    expect(JSON.stringify(offered.facts)).not.toContain(line);
    expect(receipt).toMatchObject({
      head,
      choice: "merge:d:d-meter",
      direction: { id: d.id, revision: 1 },
    });
    const activity = (row: number | undefined) =>
      h.tasks.timeline(task.id).find((e) => e.data?.mergeDecision === row && e.kind === "note");
    expect(activity(receipt?.row)?.text).toContain(head.slice(0, 12));
    expect(activity(receipt?.row)?.text).toContain("d:d-meter");
    expect(owner.current(record())).toEqual(receipt);
    // The batch can retry this exact approval after excluding it. A tell to rebuild is not a new head.
    const competing = "fix/resumed-reading";
    git("switch", "-c", competing, "main");
    writeFileSync(join(repo.dir, "meter.ts"), "export const initialMeterReading = null;\n");
    git("add", "meter.ts");
    git("commit", "-m", "Wait for a resumed meter reading");
    const first = {
      taskId: "resumed-reading",
      branch: competing,
      head: git("rev-parse", "HEAD"),
      title: "Wait for a resumed meter reading",
      body: "",
      at: 1,
    };
    git("switch", "main");
    const candidate = {
      taskId: task.id,
      branch,
      head,
      title: card.title,
      body: "",
      at: 2,
      approval: `offer-${receipt!.row}`,
      onBatch: { head: practice, members: [{ taskId: "meter-units", head: practice }] },
    };
    const at = Date.now();
    const result = await combine({
      repoDir: repo.dir,
      remote: repo.dir,
      defaultBranch: "main",
      changes: [first, candidate],
      at,
    });
    const excluded = combined(h.repos.get(project.id)!.batch!, result, {
      branch: "infinitary-batch/meter",
      at,
    });
    const told = toldRebuild(excluded, candidate, at + 1);
    h.repos.recordBatch(project.id, told.record);
    expect(told.record.leftOut).toMatchObject([
      {
        taskId: task.id,
        head,
        candidate: { approval: candidate.approval },
        rebuild: { head: result.head },
      },
    ]);
    expect(owner.current(record(), undefined, head)).toEqual(receipt);
    applicable = [];
    expect(owner.current(record())).toMatchObject({ choice: "ask:author" });
    applicable = [d];
    d.revision = 2;
    expect(owner.current(record())).toMatchObject({ choice: "ask:author" });
    expect(
      await owner.offer(record(), undefined, card, METER_RISK, offered.yes("d:d-meter")),
    ).toMatchObject({ choice: "ask:author" });
    const revised = await forAuthor(owner, record(), card);
    const second = await owner.offer(
      record(),
      undefined,
      card,
      METER_RISK,
      revised.yes("d:d-meter"),
    );
    expect(second?.row).not.toBe(receipt?.row);
    expect(second?.choice).toBe("merge:d:d-meter");
    h.tasks.delivery.recordChangeEvidence(task.id, { headSha: git("rev-parse", "main") });
    expect(owner.current(record())).toMatchObject({ choice: "ask:author" });
    h.tasks.delivery.recordChangeEvidence(task.id, { headSha: head });
    ledger.endMergeDecisions(Date.now());
    expect(owner.current(record())).toMatchObject({ choice: "ask:author" });
    const changed = { ...card, body: "<p>Also changes the displayed units.</p>" };
    const pending = owner.offer(record(), undefined, changed, METER_RISK, revised.yes("d:d-meter"));
    expect(owner.current(record())).toBe("checking");
    expect(await pending).toMatchObject({ choice: "ask:author" });
  } finally {
    vi.useRealTimers();
    repo.dispose();
  }
});
