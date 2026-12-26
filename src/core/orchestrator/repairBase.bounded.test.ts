import { type BatchMember, type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import type { MergeRepairDeclaration } from "@shared/checkRepair";
import type { MergeReview } from "@shared/mergeReview";
import { afterEach, expect, it, vi } from "vitest";
import { type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { FakeForge } from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { MergeAuthorization } from "../storage/taskRecordTypes";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { currentCarefulApproval } from "./carefulRepair";
import { ChangeContext } from "./changeContext";
import { createChangeDelivery } from "./changeDelivery";

/**
 * The rule (docs/delivery-rigor.md, "Repairs"; INF-18671's and INF-18695's goals): a repair of an
 * approved change, at any rigor, keeps the change's approval only on a base whose work is approved
 * for the branch the change merges into. That base is a commit of that branch, whether its newest
 * or an older one; a version of the project's batches whose changes all still go in, or one the
 * change is carried from as its own difference alone; or another task's version that, as the
 * repair is declared, a merge approval of that task puts into that branch - one that covers the
 * version, stands or was spent by its merge, and names this project's address and a request into
 * that branch, of a task that is open or closed with its work merged. A repair is read from its new
 * base, so any other base would bring in work nobody approved there.
 *
 * Bounded checks: every case below at each rigor, each a crewmate's own declaration through the
 * check service, over the record's real writers. The expected answer is typed from the rule for
 * each value, never read from the code. Git's reading of the lineage is a stand-in that finds the
 * approved work unchanged (`repairLineage.bounded.test.ts` owns it), so only the base decides.
 */

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/repair-base-check.md): 972 declarations in one test.
vi.setConfig({ testTimeout: 85_000 });

afterEach(() => vi.restoreAllMocks());

const ORIGIN = "https://github.com/acme/meter.git";
const RIGORS = ["reviewed", "standard"] as const;
type Rigor = (typeof RIGORS)[number];
const REFUSED: Record<Rigor, string> = {
  reviewed: "could not verify the repaired head and its base at the approved destination",
  standard: "Repair declaration refused: ",
};
/** A branch that work of its own goes into, beside the default branch. */
const RELEASE = "release/2";

/** Whose project the other task's version is in. */
const PROJECTS = { "this project": true, "another project": false };
/** What the version is to the other task's approval. */
const VERSIONS = {
  "the version it approved": true,
  "a repair it accepted": true,
  "a later push it does not cover": false,
};
const APPROVALS = {
  none: false,
  standing: true,
  consumed: true,
  revoked: false,
  invalidated: false,
  superseded: false,
};
/** Whether the other task is open or closed with its work merged, which a dropped one never is. */
const CLOSES = { live: true, merged: true, dropped: false };
/** Where the other task's change merges; the declaring change goes into the default branch, main. */
const DESTINATIONS = {
  "the default branch": true,
  "a pull request into main": true,
  "a branch of its own": false,
  "a pull request into a release branch": false,
  "the project's former address": false,
  // The branch's row follows the request the task opened since, so where the approved one goes is
  // read from the reviewed request the approval kept, or from the row a merged request keeps.
  "a release request, before one into main": false,
  "a request into main, before a release one": "once it merged",
  "a reviewed release request, before one into main": false,
  "a reviewed request into main, before a release one": true,
};
const names = <T extends object>(values: T) => Object.keys(values) as (keyof T & string)[];

/** The declaring changes' pushed branches and the branches work goes into, past every base of another task. */
class PushedBranches extends FakeForge {
  override change = null;
  constructor(private readonly tips: Record<string, string>) {
    super();
  }
  async branchHead(branch: string): Promise<string> {
    return this.tips[branch] ?? branch.replace("inf/own-", "repaired-");
  }
}

function world(
  dir = scratchDir("infinitary-repair-base-"),
  tips: Record<string, string> = { main: "mainmovedon" },
) {
  const db = freshDatabase();
  const tasks = new TaskService({ db, now: () => 1_000, strict: true });
  for (const [id, path, origin] of [
    ["meter", dir, ORIGIN],
    ["gauge", scratchDir("infinitary-repair-base-"), "https://github.com/acme/gauge.git"],
  ] as const)
    seedProject(db, { id, name: id, path, origin, delivery: "queue-pr" });
  const repos = new RepoRegistry(db, dir);
  const service = createChangeDelivery({
    tasks,
    repos,
    forgeFor: () => new PushedBranches(tips),
    validateRange: async () => {},
    // A declaration also looks up the branch its work goes into, for the lineage alone. Git finds
    // none in a scratch folder, and only after seven reads, so 972 of them outran this test's budget.
    workspace: {
      reviewChangeReading: async () => null,
      taskReviewBase: async () => "refs/remotes/origin/main",
    },
    lineageFacts: async () => ({
      known: true,
      toHeadHere: true,
      baseInTo: true,
      approvedPaths: ["src/meter.ts"],
      repairedPaths: ["src/meter.ts"],
    }),
  });
  return { tasks, repos, service, dir };
}

type Case = {
  project: keyof typeof PROJECTS;
  version: keyof typeof VERSIONS;
  approval: keyof typeof APPROVALS;
  close: keyof typeof CLOSES;
  destination: keyof typeof DESTINATIONS;
};

/** An approval as the app records one: its target names the project's address and the request. */
function approvalOf(
  id: string,
  target: { repoId: string; owner?: string; branch: string; prNumber?: number },
  over: Partial<MergeAuthorization>,
): MergeAuthorization {
  const approval = standingApproval();
  const { prNumber: _number, ...place } = approval.target;
  return {
    ...approval,
    id,
    target: { ...place, owner: "acme", name: target.repoId, ...target },
    ...over,
  };
}

/** The request each destination was approved for, and the one its task has opened since. */
const REQUESTS: Partial<
  Record<
    keyof typeof DESTINATIONS,
    { number: number; base: string; reviewed?: true; since?: { number: number; base: string } }
  >
> = {
  "a pull request into main": { number: 31, base: "main" },
  "a pull request into a release branch": { number: 31, base: RELEASE },
  "a release request, before one into main": {
    number: 23,
    base: RELEASE,
    since: { number: 24, base: "main" },
  },
  "a request into main, before a release one": {
    number: 23,
    base: "main",
    since: { number: 24, base: RELEASE },
  },
  "a reviewed release request, before one into main": {
    number: 23,
    base: RELEASE,
    reviewed: true,
    since: { number: 24, base: "main" },
  },
  "a reviewed request into main, before a release one": {
    number: 23,
    base: "main",
    reviewed: true,
    since: { number: 24, base: RELEASE },
  },
};

/** The other task's change, with the version the repair sits on and the approval it had. */
function other(tasks: TaskService, dir: string, n: number, at: Case): void {
  const id = `other-${n}`;
  const branch = `inf/${id}`;
  const repoId = at.project === "this project" ? "meter" : "gauge";
  const base = `base-${n}`;
  const request = REQUESTS[at.destination];
  seedTask(tasks, {
    id,
    title: "Export the meter",
    status: "completed",
    repoId,
    repoDir: dir,
    branch,
    ...(at.destination === "a branch of its own"
      ? { shape: { kind: "implement", into: RELEASE } }
      : {}),
  });
  const approvedHead = at.version === "the version it approved" ? base : `first-${n}`;
  const review: MergeReview | undefined = request?.reviewed && {
    id: `mr${n}`,
    kind: "github",
    host: "github.com",
    owner: "acme",
    name: repoId,
    number: request.number,
    headSha: approvedHead,
    base: request.base,
    branch,
    method: "squash",
    title: "feat: export the meter",
    at: 1,
  };
  seedDelivery(tasks, id, {
    headSha: base,
    ...(request ? { prNumber: request.number, prBase: request.base } : {}),
    ...(at.approval === "none"
      ? {}
      : {
          mergeAuthorization: approvalOf(
            `approval-${id}`,
            {
              repoId,
              branch,
              ...(request ? { prNumber: request.number } : {}),
              ...(at.destination === "the project's former address" ? { owner: "acme-old" } : {}),
            },
            {
              approvedHead,
              status: at.approval,
              ...(at.approval === "consumed"
                ? {
                    receipt: {
                      head: at.version === "a later push it does not cover" ? approvedHead : base,
                      sha: `merged-${n}`,
                      at: 3,
                    },
                  }
                : {}),
              ...(review ? { review } : {}),
              lineage:
                at.version === "a repair it accepted"
                  ? [
                      {
                        fromHead: approvedHead,
                        toHead: base,
                        newBase: "mainearlier",
                        impact: "none",
                        changedPaths: [],
                        evidence: "brought up to date with the default branch",
                        validation: "the unit tests",
                        generation: 1,
                        at: 2,
                      },
                    ]
                  : [],
            },
          ),
        }),
  });
  if (request?.since)
    seedDelivery(tasks, id, {
      headSha: `next-${n}`,
      prNumber: request.since.number,
      prBase: request.since.base,
    });
  if (at.close === "merged") tasks.close(id, { status: "done", reason: "merged", actor: "host" });
  if (at.close === "dropped")
    tasks.close(id, { status: "dropped", reason: "discarded", actor: "captain" });
}

/** The approved change, whose record names no base, with its repair pushed. */
function own(tasks: TaskService, dir: string, n: number, rigor: Rigor, into = "main"): string {
  const id = `own-${n}`;
  const branch = `inf/${id}`;
  const head = `approved-${n}`;
  seedTask(tasks, {
    id,
    title: "Ship the meter",
    status: "completed",
    repoId: "meter",
    repoDir: dir,
    branch,
    ...(into === "main" ? {} : { shape: { kind: "implement", into } }),
  });
  const proof = noSurfaceProof(head);
  if (rigor === "reviewed")
    tasks.updateFields(id, { policies: { rigor: "reviewed" } }, "firstmate");
  seedDelivery(tasks, id, {
    headSha: head,
    mergeAuthorization: approvalOf(
      `approval-${id}`,
      { repoId: "meter", branch },
      { approvedHead: head },
    ),
    ...(rigor === "reviewed"
      ? {
          reviewSha: head,
          reviewVerdict: "pass",
          liveValidation: proof,
          carefulApprovals: [
            {
              offerId: "offer-1",
              at: 1,
              target: { repoId: "meter", origin: ORIGIN, branch },
              head,
              reviewHead: head,
              proofHead: head,
              proofRevision: 1,
              scenarioRevision: proof.scenarioRevision,
              scope: "same-change",
            },
          ],
        }
      : {}),
  });
  return id;
}

/** The crewmate declares its repair on `newBase`: whether the approval now covers it, and the answer. */
async function declared(
  { tasks, service }: Pick<ReturnType<typeof world>, "tasks" | "service">,
  n: number,
  rigor: Rigor,
  newBase: string,
) {
  const id = `own-${n}`;
  const conflictRepair: MergeRepairDeclaration = {
    fromHead: `approved-${n}`,
    toHead: `repaired-${n}`,
    newBase,
    impact: "none",
    changedPaths: [],
    evidence: "moved onto that version with the change as it was approved",
    validation: "the unit tests",
  };
  const answer = await service.checkTool.checkForCrew(id, { conflictRepair });
  const record = tasks.get(id);
  const covers =
    record?.delivery?.mergeAuthorization?.lineage.at(-1)?.toHead === `repaired-${n}` &&
    (rigor === "standard" || currentCarefulApproval(record)?.repair?.toHead === `repaired-${n}`);
  return { covers, answer };
}

it.each(RIGORS)(
  "keeps an approval at the %s rigor on another task's version only where that task's merge approval puts it in, in every bounded case",
  async (rigor) => {
    // Main holds none of these versions; the test below reads a branch's commits with git.
    vi.spyOn(ChangeContext.prototype, "branchHolds").mockResolvedValue(false);
    const at = world();
    const cases = names(PROJECTS).flatMap((project) =>
      names(VERSIONS).flatMap((version) =>
        names(APPROVALS).flatMap((approval) =>
          names(CLOSES).flatMap((close) =>
            names(DESTINATIONS).map(
              (destination): Case => ({ project, version, approval, close, destination }),
            ),
          ),
        ),
      ),
    );
    const wrong: string[] = [];
    let kept = 0;
    for (const [n, item] of cases.entries()) {
      other(at.tasks, at.dir, n, item);
      own(at.tasks, at.dir, n, rigor);
      const { covers, answer } = await declared(at, n, rigor, `base-${n}`);
      const expected =
        PROJECTS[item.project] &&
        VERSIONS[item.version] &&
        APPROVALS[item.approval] &&
        CLOSES[item.close] &&
        (DESTINATIONS[item.destination] === "once it merged"
          ? item.approval === "consumed"
          : DESTINATIONS[item.destination]);
      if (covers) kept++;
      if (
        covers !== expected ||
        answer.includes(REFUSED[rigor]) === expected ||
        answer.includes("is not approved to go into main") === expected
      )
        wrong.push(
          `${Object.values(item).join(", ")}: expected ${expected ? "kept" : "refused"}, got ${answer.split("\n")[0]}`,
        );
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(cases).toHaveLength(972);
    expect(kept).toBe(28);
  },
);

/** What became of the other change a batch version carried, and whether its work there still goes in. */
const CARRIED = { "still approved": true, "merged since": true, "withdrawn since": false };
/** Into which of the two branches each commit goes, whatever became of a batch's changes. */
const COMMITS = {
  "main's newest commit": ["main"],
  "an older commit of main": ["main"],
  "the release branch's newest commit": [RELEASE],
  "a commit nothing records": [],
};
/** The project's batches go into main; `always` where only the change's own difference is carried from it. */
const BATCHES = {
  "a version the crewmate was told to rebuild on": "always",
  "the held version its fix is built on": "always",
  "the open batch's version": "with its changes",
  "an earlier version of the open batch": "with its changes",
  "an early run's version, with its fix": "with its changes",
  "a version of a batch that ended": "never",
} as const;

/** The project in real git: main with two commits past where the release branch left it, and work on neither. */
function branches(at: Host) {
  const commit = (path: string) => {
    write(at.work, path, `export const name = "${path}";\n`);
    run(at.work, "add", "-A");
    run(at.work, "commit", "-qm", `feat: add ${path}`);
    return run(at.work, "rev-parse", "HEAD");
  };
  run(at.work, "checkout", "-qb", RELEASE);
  const release = commit("src/hotfix.ts");
  run(at.work, "push", "-q", "origin", RELEASE);
  run(at.work, "checkout", "-q", "main");
  const older = commit("src/legend.ts");
  const newest = commit("src/axis.ts");
  run(at.work, "push", "-q", "origin", "main");
  run(at.work, "checkout", "-qb", "batch");
  const batch = commit("src/export.ts");
  run(at.work, "push", "-q", "origin", "batch");
  run(at.home, "fetch", "-q", "origin", "batch", RELEASE);
  // The checkout names the project's own address, which this computer's git reads from the bare one.
  run(at.home, "config", "remote.origin.url", ORIGIN);
  run(at.home, "config", `url.${at.bare}.insteadOf`, ORIGIN);
  return { release, older, newest, batch };
}

/** The project's batch record where `on` is a version of the kind `base` names, carrying `carried`. */
function batchOf(
  base: keyof typeof BATCHES,
  ownId: string,
  on: string,
  carried: { taskId: string; head: string },
): BatchRecord {
  const member = (taskId: string, head: string): BatchMember => ({
    taskId,
    head,
    branch: `inf/${taskId}`,
    title: "feat(export): add a CSV export",
    body: "",
    at: 1,
    commit: `${head}-in-batch`,
  });
  const open = {
    branch: "infinitary-batch/meter",
    base: "mainmovedon",
    since: 1,
    head: on,
    members: [member(carried.taskId, carried.head)],
  };
  const recombined = { ...open, head: "recombined", members: [member("legend", "legend-head")] };
  const repairSet = { held: ["recombined"], members: [], sentBack: [] };
  switch (base) {
    case "a version the crewmate was told to rebuild on":
      return {
        ...EMPTY_BATCH_RECORD,
        rebuilds: [
          { taskId: ownId, head: "clashed", on, branch: open.branch, members: [carried], at: 1 },
        ],
      };
    case "the held version its fix is built on":
      return {
        ...EMPTY_BATCH_RECORD,
        repairSet: { ...repairSet, held: [on], fixes: [{ taskId: ownId, base: on }] },
      };
    case "the open batch's version":
      return { ...EMPTY_BATCH_RECORD, open };
    case "an earlier version of the open batch":
      return {
        ...EMPTY_BATCH_RECORD,
        open: { ...recombined, earlier: [{ head: on, members: [carried] }] },
      };
    case "an early run's version, with its fix":
      return {
        ...EMPTY_BATCH_RECORD,
        open: recombined,
        repairSet: {
          ...repairSet,
          fixes: [
            {
              taskId: carried.taskId,
              trial: {
                task: carried.taskId,
                version: carried.head,
                head: on,
                base: "recombined",
                members: open.members,
                at: 1,
              },
            },
          ],
        },
      };
    case "a version of a batch that ended":
      return { ...EMPTY_BATCH_RECORD, endedVersions: [{ head: on, at: 1, tasks: [] }] };
  }
}

it.each(RIGORS)(
  "keeps an approval at the %s rigor on a commit of the branch it merges into and on a batch's version only while its changes go in, in every bounded case",
  async (rigor) => {
    const project = host();
    const at = branches(project);
    const service = world(project.home, { main: at.newest, [RELEASE]: at.release });
    const { tasks, repos, dir } = service;
    const commits: Record<keyof typeof COMMITS, string> = {
      "main's newest commit": at.newest,
      "an older commit of main": at.older,
      "the release branch's newest commit": at.release,
      "a commit nothing records": at.batch,
    };
    const bases = [
      ...names(COMMITS).map((base) => ({ base, into: COMMITS[base] as readonly string[] })),
      ...names(BATCHES).flatMap((base) =>
        names(CARRIED).map((carried) => ({
          base,
          carried,
          into:
            BATCHES[base] === "always" || (BATCHES[base] !== "never" && CARRIED[carried])
              ? ["main"]
              : [],
        })),
      ),
    ];
    // Into the release branch no batch version stands, even while its changes go into main.
    const cases = ["main", RELEASE].flatMap((goes) =>
      bases
        .filter(
          (base) => goes === "main" || !("carried" in base) || base.carried === "still approved",
        )
        .map((base) => ({ ...base, goes })),
    );
    const wrong: string[] = [];
    for (const [n, item] of cases.entries()) {
      const id = own(tasks, dir, n, rigor, item.goes);
      if ("carried" in item) {
        const carried = { taskId: `other-${n}`, head: `base-${n}` };
        other(tasks, dir, n, {
          project: "this project",
          version: "the version it approved",
          approval: {
            "still approved": "standing",
            "merged since": "consumed",
            "withdrawn since": "revoked",
          }[item.carried] as Case["approval"],
          close: item.carried === "merged since" ? "merged" : "live",
          destination: "the default branch",
        });
        repos.recordBatch("meter", batchOf(item.base, id, at.batch, carried));
      }
      const newBase = "carried" in item ? at.batch : commits[item.base];
      const { covers, answer } = await declared(service, n, rigor, newBase);
      const expected = item.into.includes(item.goes);
      if (
        covers !== expected ||
        answer.includes(`is not approved to go into ${item.goes}`) === expected
      )
        wrong.push(
          `${item.base}${"carried" in item ? `, ${item.carried}` : ""}, into ${item.goes}: expected ${expected ? "kept" : "refused"}, got ${answer.split("\n")[0]}`,
        );
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(cases).toHaveLength(32);
  },
);
