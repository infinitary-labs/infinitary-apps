import { createRequire } from "node:module";
import { vi } from "vitest";
import { passMark } from "../../scripts/intake-labels.mjs";
import {
  addPull,
  addRun,
  emptyWorld,
  HOUR,
  iso,
  MINUTE,
  outsideGitHub,
  type Pull,
  project,
  say,
  type World,
} from "./outsideGitHub";
import { githubScript, loadYamlFile, root } from "./releaseWorkflows";

/**
 * The workflow that starts a reviewed outside version's checks (.github/workflows/outside-start.yml), run
 * as GitHub runs its step over the GitHub in memory of ./outsideGitHub.ts, and what a version's checks do there.
 */

export const workflow = loadYamlFile(".github/workflows/outside-start.yml") as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<
    string,
    {
      if: string;
      "runs-on": string;
      permissions: Record<string, string>;
      steps: { uses?: string; run?: string; with?: Record<string, unknown> }[];
    }
  >;
};
export const job = workflow.jobs.start as (typeof workflow.jobs)[string];

const NEXT_LOOK = new Error("The next look");

/**
 * Runs the workflow's own step over `world` and gives GitHub's writes, the workflows it started by
 * name, the lines said and any failure. It ends where the script would wait for its next look, unless
 * `meanwhile` says what happens in each such wait; the seconds between two reads of one run just pass.
 */
export async function run(
  world: World,
  {
    event = "schedule",
    pull = "",
    meanwhile = [],
    ...options
  }: { event?: string; pull?: string; meanwhile?: (() => void)[] } & Partial<
    NonNullable<Parameters<typeof outsideGitHub>[1]>
  > = {},
) {
  const { github, writes, woke, reads } = outsideGitHub(world, options);
  const waits = [...meanwhile];
  let looksAgain = false;
  const said: string[] = [];
  const failures: string[] = [];
  const summary = { addRaw: () => summary, write: async () => summary };
  const core = {
    info: (text: string) => said.push(text),
    setFailed: (why: string) => failures.push(why),
    summary,
  };
  vi.stubEnv("GITHUB_WORKSPACE", root);
  vi.stubEnv("PULL", pull);
  vi.useFakeTimers({ now: world.now, toFake: ["Date"] });
  vi.stubGlobal("setTimeout", (resume: () => void, ms: number) => {
    if (ms < MINUTE) {
      world.now += ms;
      vi.setSystemTime(world.now);
      resume();
      return;
    }
    const next = waits.shift();
    if (!next) {
      looksAgain = true;
      stop(NEXT_LOOK);
      return;
    }
    world.now += ms;
    vi.setSystemTime(world.now);
    next();
    resume();
  });
  let stop: (why: Error) => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = reject;
  });
  try {
    const step = githubScript(String(job.steps.at(-1)?.with?.script), [
      "github",
      "context",
      "core",
      "require",
    ]);
    const context = { repo: project, eventName: event, ref: "refs/heads/main" };
    await Promise.race([step(github, context, core, createRequire(import.meta.url)), stopped]);
  } catch (error) {
    if (error !== NEXT_LOOK) throw error;
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
  return { writes, woke, reads: reads.count, looksAgain, said: said.join("\n"), failures };
}

/** One accepted pull request whose newest version a review passed. */
export function passed(change: (world: World, pull: Pull) => void = () => {}) {
  const world = emptyWorld();
  const pull = addPull(world, 1897, "ann");
  say(world, 1897, `The change reads well.\n\n${passMark(pull.head.sha)}`);
  change(world, pull);
  return { world, pull };
}
export const waiting = (world: World, sha: string) =>
  world.runs.filter((each) => each.head_sha === sha && each.conclusion === "action_required");
export const namesWaiting = (world: World, sha: string) =>
  waiting(world, sha).map((each) => each.name);
/** Allows a version's runs, all but the Mac run unless `macs`, as of `at`. */
export const allow = (world: World, sha: string, at: string, macs = false) => {
  for (const each of waiting(world, sha).filter((one) => macs || one.name !== "contributors-mac"))
    Object.assign(each, {
      status: "in_progress",
      conclusion: null,
      run_attempt: 2,
      allowed_at: at,
      run_started_at: at,
      updated_at: at,
    });
};
/** Ends a version's runs that were allowed, each the same way. */
export const end = (world: World, sha: string, conclusion: string, failedJobs: string[] = []) => {
  for (const each of world.runs.filter((one) => one.head_sha === sha && one.run_attempt > 1)) {
    Object.assign(each, { status: "completed", conclusion });
    world.jobs[each.id] = failedJobs;
  }
};
export const LINUX = "Pull request · Contributor's desktop checks / Pull request · Linux journeys";
/** Outside versions whose checks started an hour ago and passed. */
export const startEarlier = (world: World, count: number) => {
  for (let index = 0; index < count; index++)
    addRun(world, "ci", {
      conclusion: "success",
      head_sha: index.toString(16).padStart(40, "c"),
      head_repository: { full_name: `other${index}/infinitary-apps` },
      run_attempt: 2,
      run_started_at: iso(world.now - HOUR),
    });
};
