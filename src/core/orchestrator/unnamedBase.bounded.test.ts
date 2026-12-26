import { EMPTY_BATCH_RECORD } from "@shared/batches";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type BatchHostForge, standInGit } from "../../../tests/helpers/batchHost";
import { AT, type Host, host, run, write } from "../../../tests/helpers/combineHost";
import {
  approvalOf,
  branchOf,
  type Change,
  EXPORT,
  home,
  LEGEND,
  PARSER,
  REPO,
} from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { combine, LEFT_OUT_WORDS } from "../batches/combine";
import type { MergeAuthorization } from "../storage/taskRecordTypes";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): real git, up to 24 lines and batches to a test.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * Intent: INF-18663's goal: "A change whose crewmate moved its branch onto another task's approved
 * version goes into a batch as its own difference from that version, or waits behind that task, even
 * though the change's record names no base." INF-17917 was combined whole, with INF-16041's commits,
 * and left out as clashing with the commit that had merged them.
 *
 * As one rule: a change whose record names no base, on a branch that holds a version of another
 * task's own change that merges on an approval of its own, never goes into a batch with that task's
 * work. It goes as its own difference from that version once the version is merged or ahead of it in
 * the batch, waits in line while that task is open without that, and is left out, as one whose
 * record names that task is, when that task's version there or merged is another one or that task
 * closed unmerged while the change waited. Work with no approval of its own, or whose task had
 * closed unmerged before, goes in with the change that holds it (INF-17265's rule for a repair),
 * unless an accepted repair moved the change onto it: that repair's paths are read from there, so
 * the change's approval never covered the work under it. An approval that ends while the change
 * waits, or in a formed batch, keeps the change waiting too: INF-18671, which lets such a repair be
 * accepted, reads the other task's approval only then and leaves what ends later to this rule.
 *
 * Bounded check: every branch start below, for every state of the other task, for a change that
 * joins the line now and for one an earlier build saved there, through the app's own wiring, task
 * record, line and combine over real git. The host's pull request is a stand-in.
 */

/** The other task's approved version, and what the default branch made of the same line later. */
const FIRST = "export const parse = (text: string) => new Date(text.concat('Z'));\n";
const APPROVED = "export const parse = (text: string) => new Date(text + 'Z');\n";
const LATER = "export const parse = (text: string) => zoned(text);\n";
const NOW = "export const parse = (text: string) => zoned(text.trim());\n";

/** The version a change was approved at before a repair moved it; only its approval names it. */
const BEFORE_THE_MOVE = "5".repeat(40);

const STARTS = [
  "the default branch",
  "the approved version",
  "the approved version, brought up to date by a merge of the default branch",
  "an earlier pushed version",
  "a third task's version, built on the approved version",
] as const;
type Start = (typeof STARTS)[number];

const STATES = [
  "approved and in line ahead of it",
  "approved and in line after it",
  "approved and out of the line",
  "its approval ended",
  "its approval ended while the change waited",
  "its approval ended once the batch had formed",
  "merged",
  "closed unmerged before",
  "closed unmerged after a repair moved the change onto it, before the change was in line",
  "closed unmerged while the change waited",
  "never approved",
  "never approved, and a repair moved the change onto it",
] as const;
type State = (typeof STATES)[number];

/** A change that joins the line now, and one an earlier build saved there with no base. */
const JOINED = ["now", "saved by an earlier build"] as const;

type Project = {
  at: Host;
  /** The other task's versions: pushed first, then approved. */
  first: string;
  approved: string;
  /** The third task's approved version, on the other task's. */
  third: string;
  landed: string;
  /** The default branch as a branch brought up to date with it holds it. */
  later: string;
  heads: Record<Start, string>;
};

const slug = (start: Start) => `fm/task-${LEGEND.id}-${STARTS.indexOf(start)}`;

/** The project where it lives, with the other task's work merged and changed since, or not merged. */
function project(merged: boolean): Project {
  const at = host();
  run(at.home, "config", `url.${at.bare}.insteadOf`, "https://github.com/acme/meter.git");
  const start = run(at.home, "rev-parse", "origin/main");
  const commit = (from: string, path: string, text: string, onto?: string) => {
    run(at.work, "checkout", "--quiet", "--detach", from);
    if (onto) run(at.work, "merge", "--quiet", "--no-edit", "-X", "theirs", onto);
    write(at.work, path, text);
    run(at.work, "add", "-A");
    run(at.work, "commit", "--quiet", "-m", `wip: write ${path}`);
    return run(at.work, "rev-parse", "HEAD");
  };
  const push = (head: string, branch: string) => {
    run(at.work, "push", "--quiet", "--force", "origin", `${head}:refs/heads/${branch}`);
    return head;
  };
  const first = commit(start, "src/parser.ts", FIRST);
  const approved = push(commit(start, "src/parser.ts", APPROVED), branchOf(PARSER));
  const third = push(
    commit(approved, "src/export.ts", "export const csv = 1;\n"),
    branchOf(EXPORT),
  );
  const moved = commit(start, "src/report.ts", "export const rows = ['date', 'zone'];\n");
  const landed = merged ? commit(moved, "src/parser.ts", APPROVED) : moved;
  // What a branch brought up to date after the landing holds, and what the default branch is now.
  const later = merged ? commit(landed, "src/parser.ts", LATER) : landed;
  push(merged ? commit(later, "src/parser.ts", NOW) : later, "main");
  run(at.home, "fetch", "--quiet", "origin");
  const from: Record<Start, [string, string?]> = {
    "the default branch": [later],
    "the approved version": [approved],
    "the approved version, brought up to date by a merge of the default branch": [approved, later],
    "an earlier pushed version": [first],
    "a third task's version, built on the approved version": [third],
  };
  const heads = Object.fromEntries(
    STARTS.map((name) => {
      const [on, onto] = from[name];
      return [name, push(commit(on, "src/panel.ts", "export const p = 1;\n", onto), slug(name))];
    }),
  ) as Record<Start, string>;
  return { at, first, approved, third, landed, later, heads };
}

type Outcome = {
  /** The batch's changes in order, each with the files its commit changes. */
  batch: string[];
  leftOut: string[];
  waits: string[];
};

const OTHER = "parser: src/parser.ts";
const THIRD = "export: src/export.ts";
const OWN = "panel: src/panel.ts";
const nothing: Outcome = { batch: [], leftOut: [], waits: [] };

/** What the rule says, worked out from what each branch holds and what became of the other task. */
function expected({ first, approved }: Project, start: Start, state: State): Outcome {
  const inLine = state.startsWith("approved and in line");
  const waiting =
    state === "approved and out of the line" ||
    state.startsWith("its approval ended") ||
    state === "never approved, and a repair moved the change onto it";
  const itsOwn = state === "never approved" || state === "closed unmerged before";
  const droppedSince =
    state === "closed unmerged while the change waited" ||
    state.startsWith("closed unmerged after a repair");
  if (start === "the default branch") {
    if (!inLine) return { ...nothing, batch: [OWN] };
    const batch = state === "approved and in line ahead of it" ? [OTHER, OWN] : [OWN, OTHER];
    return { ...nothing, batch };
  }
  if (start === "a third task's version, built on the approved version") {
    if (inLine) return { ...nothing, batch: [OTHER, THIRD, OWN] };
    if (waiting) return { ...nothing, waits: ["export behind parser", "panel behind parser"] };
    if (itsOwn) return { ...nothing, batch: ["export: src/export.ts src/parser.ts", OWN] };
    if (droppedSince)
      return {
        batch: [],
        leftOut: [`export: ${LEFT_OUT_WORDS.baseClosed(approved)}`],
        waits: ["panel behind export"],
      };
    return { ...nothing, batch: [THIRD, OWN] };
  }
  const held = start === "an earlier pushed version" ? first : approved;
  // The batch that formed left it out for the version it sits on, until its crewmate rebuilds it.
  if (
    start === "an earlier pushed version" &&
    state === "its approval ended once the batch had formed"
  )
    return { ...nothing, leftOut: [`panel: ${LEFT_OUT_WORDS.behindBase(approved)}`] };
  if (waiting) return { ...nothing, waits: ["panel behind parser"] };
  if (itsOwn) return { ...nothing, batch: ["panel: src/panel.ts src/parser.ts"] };
  if (droppedSince) return { ...nothing, leftOut: [`panel: ${LEFT_OUT_WORDS.baseClosed(held)}`] };
  const ahead = inLine ? [OTHER] : [];
  return start === "an earlier pushed version"
    ? { ...nothing, batch: ahead, leftOut: [`panel: ${LEFT_OUT_WORDS.behindBase(approved)}`] }
    : { ...nothing, batch: [...ahead, OWN] };
}

async function outcome(
  { at: { home: repo }, first, approved, third, landed, later, heads }: Project,
  start: Start,
  state: State,
  joined: (typeof JOINED)[number],
): Promise<Outcome> {
  const git = (forge: BatchHostForge) => {
    // The app's own reading of what a branch sits on, in place of the stand-in's.
    const { unnamedBase: _none, ...standIn } = standInGit(forge);
    return { ...standIn, combine };
  };
  const at = home(git, { path: repo, startsAt: AT });
  const batches = () => at.batches();
  await batches().control(REPO, { control: "pause" });
  const parser = { ...PARSER, head: approved };
  const pushed = (change: Change, branch: string, approval?: Partial<MergeAuthorization>) =>
    seedDelivery(at.tasks, change.id, {
      mode: "direct-pr",
      headSha: change.head,
      ...(approval
        ? {
            mergeAuthorization: approvalOf(change, {
              ...approval,
              target: { ...approvalOf(change).target, branch },
            }),
          }
        : {}),
    });
  const task = (change: Change, branch: string, approval?: Partial<MergeAuthorization>) => {
    insertTask(at.tasks, { id: change.id, repoId: REPO, branch });
    pushed(change, branch, approval);
  };
  /** The approval of a change at `head`, carried there by an accepted repair onto `newBase`. */
  const movedOnto = (newBase: string, head: string): Partial<MergeAuthorization> => ({
    approvedHead: BEFORE_THE_MOVE,
    lineage: [
      {
        fromHead: BEFORE_THE_MOVE,
        toHead: head,
        newBase,
        impact: "none",
        changedPaths: [],
        evidence: "the same change on another base",
        validation: "read both differences",
        generation: 1,
        at: 2,
      },
    ],
  });
  const moved = state.includes("a repair moved the change onto it");
  task({ ...parser, head: first }, branchOf(PARSER));
  const consent: Record<State, Partial<MergeAuthorization> | undefined> = {
    "approved and in line ahead of it": {},
    "approved and in line after it": {},
    "approved and out of the line": {},
    "its approval ended": { status: "revoked" },
    "its approval ended while the change waited": {},
    "its approval ended once the batch had formed": {},
    merged: { status: "consumed", receipt: { head: approved, sha: landed, at: 5 } },
    "closed unmerged before": { status: "revoked" },
    "closed unmerged after a repair moved the change onto it, before the change was in line": {
      status: "revoked",
    },
    "closed unmerged while the change waited": {},
    "never approved": undefined,
    "never approved, and a repair moved the change onto it": undefined,
  };
  pushed(parser, branchOf(PARSER), consent[state]);
  if (state === "merged")
    at.tasks.close(PARSER.id, { status: "done", reason: "merged", actor: "host" });
  if (state === "closed unmerged before" || state.startsWith("closed unmerged after a repair"))
    at.tasks.close(PARSER.id, { status: "dropped", reason: "cancelled", actor: "captain" });

  const inLine = (change: Change, branch: string, approvedAt: number) => ({
    taskId: change.id,
    branch,
    head: change.head,
    title: change.title,
    body: "",
    at: approvedAt,
  });
  const panel = { ...LEGEND, head: heads[start] };
  const line = [inLine(panel, slug(start), 3)];
  const under: Record<Start, string> = {
    "the default branch": later,
    "the approved version": approved,
    "the approved version, brought up to date by a merge of the default branch": approved,
    "an earlier pushed version": first,
    "a third task's version, built on the approved version": third,
  };
  task(panel, slug(start), moved ? movedOnto(under[start], panel.head) : {});
  if (start === "a third task's version, built on the approved version") {
    const csv = { ...EXPORT, head: third };
    task(csv, branchOf(EXPORT), moved ? movedOnto(approved, csv.head) : {});
    line.push(inLine(csv, branchOf(EXPORT), 4));
  }
  const endsLater = state === "its approval ended while the change waited";
  const endsInBatch = state === "its approval ended once the batch had formed";
  if (state === "approved and in line ahead of it" || endsLater || endsInBatch)
    line.push(inLine(parser, branchOf(PARSER), 1));
  if (state === "approved and in line after it") line.push(inLine(parser, branchOf(PARSER), 9));
  if (joined === "now") for (const change of line) await at.enqueue(change);
  else {
    const record = at.repos.get(REPO)?.batch ?? EMPTY_BATCH_RECORD;
    at.repos.recordBatch(REPO, { ...record, line: line.toSorted((a, b) => a.at - b.at) });
    at.restart();
  }
  await at.pass();
  if (endsLater) pushed(parser, branchOf(PARSER), { status: "revoked" });
  if (state === "closed unmerged while the change waited") {
    pushed(parser, branchOf(PARSER), { status: "revoked" });
    at.tasks.close(PARSER.id, { status: "dropped", reason: "cancelled", actor: "captain" });
  }
  await batches().control(REPO, { control: "resume" });
  await at.pass();
  if (endsInBatch) {
    expect(at.record().open?.members.map((member) => member.taskId)).toContain(PARSER.id);
    pushed(parser, branchOf(PARSER), { status: "revoked" });
    await at.pass();
    await at.pass();
  }

  const names: Record<string, string> = {};
  for (const [name, { id }] of Object.entries({ parser: PARSER, export: EXPORT, panel: LEGEND })) {
    names[id] = name;
    // The line's answer names a task by its key.
    const key = at.tasks.get(id)?.key;
    if (key) names[key] = name;
  }
  const record = at.record();
  return {
    batch: (record.open?.members ?? []).map((member) => {
      const files = run(repo, "diff", "--name-only", `${member.commit}^`, member.commit);
      return `${names[member.taskId]}: ${files.split("\n").join(" ")}`;
    }),
    leftOut: record.leftOut.map((left) => `${names[left.taskId]}: ${left.reason}`),
    waits: record.line
      .map((change) => {
        const place = batches().standing(REPO, change.taskId, change.head);
        const behind = place?.state === "waiting" ? place.behind?.taskId : undefined;
        return `${names[change.taskId]} behind ${behind ? names[behind] : "nothing"}`;
      })
      .toSorted(),
  };
}

let projects: { merged: Project; unmerged: Project };
beforeAll(() => {
  projects = { merged: project(true), unmerged: project(false) };
});

describe("a change whose record names no base, moved onto another task's version", () => {
  it.each(STARTS)("never goes in with that task's work, built on %s", async (start) => {
    const seen: string[] = [];
    const wrong: { state: State; joined: string; got: Outcome; rule: Outcome }[] = [];
    for (const state of STATES)
      for (const joined of JOINED) {
        const at = state === "merged" ? projects.merged : projects.unmerged;
        const got = await outcome(at, start, state, joined);
        const rule = expected(at, start, state);
        if (JSON.stringify(got) !== JSON.stringify(rule)) wrong.push({ state, joined, got, rule });
        seen.push(`${state} / ${joined}`);
      }
    expect(wrong).toEqual([]);
    expect(new Set(seen).size).toBe(STATES.length * JOINED.length);
  });
});
