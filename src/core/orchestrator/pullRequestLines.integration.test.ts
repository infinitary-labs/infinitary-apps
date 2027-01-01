import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/protocolVersion";
import { workOrders } from "@shared/work";
import { expect, it, vi } from "vitest";
import { computerSelectors } from "../../../tests/helpers/accountSelectors";
import { freshDatabase } from "../../../tests/helpers/database";
import { mergeApproval } from "../../../tests/helpers/mergeApproval";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { ComputerBehindError } from "../connection/contractChanges";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { PlacedSessions } from "../placed/placedSessions";
import { WorkDevices } from "../placed/workDevices";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { seedProject } from "../workspace/seedProject";
import { WorkspaceService } from "../workspace/workspaceService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 10_000 });

const taskId = "meter-unit";
const deviceId = "work-computer";
const revisionOrder = workOrders["inf:working-copy:revision"];

async function meterChange(workingBranch: "main" | "beta", placed = false) {
  const paths = appPathsFor(scratchDir("pull-request-lines-"));
  const workspace = new WorkspaceService(paths, { workingBranch: () => workingBranch });
  const repoDir = await workspace.ensureDefaultRepo();
  const commit = async (subject: string, file: string, content: string) => {
    writeFileSync(join(repoDir, file), content);
    await git(repoDir, ["add", file]);
    await git(repoDir, ["commit", "-m", subject]);
  };
  await commit("docs: document meter units", "meter.md", "Monthly totals are in megawatt-hours.\n");
  await git(repoDir, ["switch", "-c", "beta"]);
  await commit("feat: collect monthly readings", "readings.csv", "month,total\nApril,24\nMay,39\n");
  const branch = "inf/meter-unit";
  const calibration = "inf/calibration";
  let approved: string | undefined;
  if (placed) {
    await git(repoDir, ["switch", "-c", calibration]);
    await commit(
      "docs: name the calibration interval",
      "calibration.md",
      "Calibrate every July.\n",
    );
    approved = await git(repoDir, ["rev-parse", "HEAD"]);
  }
  await git(repoDir, ["switch", "-c", branch]);
  await commit("fix: correct meter units", "meter.md", "Monthly totals are in kilowatt-hours.\n");
  const headSha = await git(repoDir, ["rev-parse", "HEAD"]);

  const db = freshDatabase();
  seedProject(db, {
    id: "meter",
    path: repoDir,
    name: "Meter",
    origin: "https://github.com/octo/meter.git",
    delivery: "direct-pr",
  });
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: taskId,
    title: "Correct the meter unit",
    status: "idle",
    repoId: "meter",
    repoDir,
    branch,
    ...(placed ? { deviceId } : {}),
  });
  if (approved) {
    seedTask(tasks, {
      id: "calibration",
      title: "Name the calibration interval",
      repoId: "meter",
      repoDir,
      branch: calibration,
      status: "idle",
    });
    const approval = mergeApproval("meter", [approved]);
    seedDelivery(tasks, "calibration", {
      mode: "direct-pr",
      prNumber: 70,
      prUrl: "https://github.com/octo/meter/pull/70",
      prBase: "beta",
      headSha: approved,
      mergeAuthorization: {
        ...approval,
        target: {
          ...approval.target,
          branch: calibration,
          owner: "octo",
          name: "meter",
          prNumber: 70,
        },
      },
    });
  }
  const origin = join(scratchDir("meter-forge-"), "meter.git");
  await git(repoDir, ["clone", "--bare", "--quiet", ".", origin]);
  await git(origin, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  await git(repoDir, ["remote", "add", "origin", origin]);
  const facts = (machines?: PlacedSessions) =>
    new SettleFacts(
      {
        tasks,
        workspace,
        machines,
        repos: { get: () => undefined },
      } as unknown as CrewSupervisorOptions,
      { now: () => 3_000, taskDelivery: () => "direct-pr", reviewOpen: () => false },
    );
  return {
    origin,
    paths,
    repoDir,
    headSha,
    approved,
    tasks,
    target(prBase: "main" | "beta") {
      tasks.delivery.recordChangeEvidence(taskId, {
        prNumber: 71,
        prUrl: "https://github.com/octo/meter/pull/71",
        prBase,
        headSha,
      });
    },
    lineReader(machines?: PlacedSessions) {
      const strip = facts(machines);
      return () => strip.strip(taskId)?.match(/data-fact="lines"[^>]*><span[^>]*>([^<]+)/)?.[1];
    },
  };
}

// The reported merge-card defect: a pull request counts from its host target,
// even when a task or project would normally compare from another branch.
it.each([
  { target: "main", configured: "beta", expected: "+4 −1" },
  { target: "beta", configured: "main", expected: "+1 −1" },
] as const)(
  "counts from a pull request targeting $target, not configured $configured",
  async ({ target, configured, expected }) => {
    const change = await meterChange(configured);
    change.target(target);
    await expect.poll(change.lineReader()).toBe(expected);
  },
);

it("does not present a previous target’s count after retargeting the same head", async () => {
  const change = await meterChange("main");
  const lines = change.lineReader();
  change.target("main");
  await expect.poll(lines).toBe("+4 −1");
  change.target("beta");
  expect(lines()).toBeUndefined();
  await expect.poll(lines).toBe("+1 −1");
});

// The clone has a beta ref, but the forge tip has advanced past it.
it("fetches a stale pull request target before counting its shared commits", async () => {
  const change = await meterChange("main");
  await git(change.repoDir, ["update-ref", "refs/remotes/origin/beta", "main"]);
  change.target("beta");
  await expect.poll(change.lineReader()).toBe("+1 −1");
});

async function pairMeter(
  change: Awaited<ReturnType<typeof meterChange>>,
  changes: string[],
  workingBranch?: string,
) {
  const copies = new WorkingCopies(scratchDir("meter-computer-"), { pool: false });
  const { dir } = await copies.prepare(taskId, { origin: change.origin });
  await git(dir, ["fetch", "--quiet", "origin", "inf/meter-unit"]);
  const devices = new WorkDevices();
  const revise = vi.spyOn(copies, "revision");
  const orders: unknown[] = [];
  const detach = devices.attach({
    onWorkDevice: () => () => {},
    onViewDevice: () => () => {},
    welcomedNow: () => ({
      work: [],
      views: [],
      versions: [[deviceId, { contract: PROTOCOL_VERSION, takesWork: true, changes }]],
    }),
    ask: async (_device, channel, args) => {
      if (channel !== "inf:working-copy:revision") throw new Error(`Unexpected order: ${channel}`);
      const [order] = revisionOrder.request.parse(args);
      orders.push(order);
      return copies.revision(
        order.task,
        order.headSha,
        order.builtOn,
        order.batchBases,
        order.freshReading,
        order.workingBranch,
        order.since,
        order.fileStats,
        order.countFrom?.map((head) => ({ head })),
        order.ownEarlier,
      );
    },
  });
  const machines = new PlacedSessions({
    selectors: () => computerSelectors(() => null),
    tasks: change.tasks,
    paths: change.paths,
    devices,
    profiles: { pi: PI_CONTROL_PROFILE },
    deviceName: () => "Work computer",
    projectName: () => "Meter",
    homeRepo: async () => change.repoDir,
    workingBranch: () => workingBranch,
    broadcastEvent: () => {},
    now: () => 3_000,
  });
  return {
    machines,
    dir,
    revise,
    orders,
    async stop() {
      await Promise.allSettled(revise.mock.results.map(({ value }) => value));
      detach();
      await machines.stopCopies();
    },
  };
}

// The recount must exclude approved work without falling back to the working branch.
it("keeps the pull request target on both reads of a change on a paired computer", async () => {
  const change = await meterChange("main", true);
  const { dir, machines, orders, revise, stop } = await pairMeter(
    change,
    ["working-branch-prepare"],
    "main",
  );
  try {
    await git(dir, ["update-ref", "refs/remotes/origin/beta", "refs/remotes/origin/main"]);
    change.target("beta");
    change.lineReader(machines)();
    await expect(revise.mock.results[0]?.value).resolves.toMatchObject({
      headSha: change.headSha,
      commitsUnder: [change.approved],
    });
    await expect.poll(() => orders.length).toBe(2);
    expect(orders).toEqual([
      { task: taskId, headSha: change.headSha, workingBranch: "beta", freshReading: true },
      {
        task: taskId,
        headSha: change.headSha,
        workingBranch: "beta",
        countFrom: [change.approved],
      },
    ]);
    await expect
      .poll(() => change.tasks.get(taskId)?.delivery?.changeLines)
      .toMatchObject({ added: 1, deleted: 1 });
  } finally {
    await stop();
  }
});

// An existing merge card keeps its saved count across an app update.
it("keeps a legacy count while offline and records the target after reconnecting", async () => {
  const change = await meterChange("main");
  change.tasks.placement.setDevice(taskId, deviceId);
  const base = await git(change.repoDir, ["rev-parse", "main"]);
  change.target("main");
  seedDelivery(change.tasks, taskId, {
    changeLines: { head: change.headSha, base, added: 4, deleted: 1, at: 1 },
  });
  expect(change.lineReader()()).toBe("+4 −1");

  const { machines, orders, revise, stop } = await pairMeter(
    change,
    ["working-branch-prepare"],
    "main",
  );
  try {
    change.lineReader(machines)();
    await expect(revise.mock.results[0]?.value).resolves.toMatchObject({
      headSha: change.headSha,
      changeLines: { added: 4, deleted: 1 },
    });
    await expect
      .poll(() => change.tasks.get(taskId)?.delivery?.changeLines)
      .toMatchObject({
        head: change.headSha,
        targetBranch: "main",
        added: 4,
        deleted: 1,
      });
    expect(orders[0]).toMatchObject({ workingBranch: "main", freshReading: true });
  } finally {
    await stop();
  }
});

// An older reader can count the known default but cannot resolve an explicit target.
it("lets an older computer count the known default without guessing at another target", async () => {
  const change = await meterChange("main");
  await git(change.repoDir, ["fetch", "--quiet", "origin", "main"]);
  await git(change.repoDir, ["remote", "set-head", "origin", "main"]);
  const { machines, orders, stop } = await pairMeter(change, []);
  const count = (target: string) =>
    machines.revision(
      deviceId,
      taskId,
      change.headSha,
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      target,
    );
  try {
    await expect(count("main")).resolves.toMatchObject({ changeLines: { added: 4, deleted: 1 } });
    await expect(count("beta")).rejects.toThrow(ComputerBehindError);
    await git(change.repoDir, ["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
    await expect(count("main")).rejects.toThrow(ComputerBehindError);
    expect(orders).toEqual([{ task: taskId, headSha: change.headSha, freshReading: true }]);
  } finally {
    await stop();
  }
});
