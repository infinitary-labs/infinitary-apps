/**
 * Closes the issues `closing.mjs` said may close, with no model (docs/outside-intake.md, "Closed on
 * GitHub"): it posts each one's reply as this repository's workflow account and applies the reply's
 * mark. It runs in a job that can write to issues and never holds the plan's token.
 *
 * It trusts nothing it was handed beyond the closers' find: just before each close it reads the issue,
 * the older one a repeat names and main's setting again, and decides anew, so what moved since leaves
 * the issue alone.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLOSED_AS_SETTLED, NEEDS_MAINTAINER, PR_WELCOME, removeLabel } from "../../intake-labels.mjs";
import { applyDisposition } from "../../triage-mark.mjs";
import { GITHUB_CLOSES, postsUntil, readClosesSetting, SETTING_FILE } from "../sending.mjs";
import { readWrongCloses } from "../settled-closes.mjs";
import { decideClosing } from "./closing.mjs";
import { readMetas } from "./gate.mjs";
import { gitHubReader } from "./github.mjs";

/** GitHub asks for at least a second between writes that notify people. */
const PAUSE_MS = 1_000;
/** A post still unanswered then may have landed, so it is never sent again. */
const WRITE_TIMEOUT_MS = 60_000;
/** The mark's writes end the same however often they run, so a passing fault is tried again. */
const MARK_TRIES = 3;

/** Why an issue that may close by `decideClosing` is still left alone, or null. */
export function heldNow({ decision, meta, now }) {
  if (!decision.close) return decision.reasons.join("; ");
  // Past its time a new bug's reply could meet a local round's own.
  if (!(meta.labels ?? []).includes(PR_WELCOME) && !(now < postsUntil(meta.createdAt))) return "a local round answers it by now";
  return null;
}

/**
 * Closes each of `closings`, `{find, digest, passed}`, in turn. `mainCloses` reads whether main lets
 * GitHub close now, asked before every close, so turning it off stops a run under way. Returns one
 * outcome for each, and whether anything now waits for the local round.
 */
export async function postClosings({ github, gh, owner, repo, closings, mainCloses, now = Date.now, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const outcomes = [];
  let owed = false;
  /** Why every later issue is left open, and whether that is a failure. */
  let stopped = null;
  let wrong = null;
  const readNow = async (number) => (await readMetas(gh, [number], { pulls: true }))[number];
  for (const { find, digest, passed } of closings) {
    const { number } = find;
    const left = (why, failed = false) => outcomes.push({ number, outcome: "left open", failed, why });
    if (stopped) {
      left(stopped.why, stopped.failed);
      continue;
    }
    try {
      if (!(await mainCloses())) stopped = { why: "main's setting is off now", failed: false };
      else {
        // Once, before the first close: GitHub's lists can show one just closed as open for a moment.
        wrong ??= await readWrongCloses(gh);
        if (wrong.length) stopped = { why: `closing stopped, since the closes of ${wrong.map((n) => `#${n}`).join(" and ")} proved wrong`, failed: false };
      }
    } catch {
      stopped = { why: "main's setting or the earlier closes could not be read", failed: true };
    }
    if (stopped) {
      left(stopped.why, stopped.failed);
      continue;
    }
    const meta = await readNow(number);
    const older = find.older ? (await readMetas(gh, [find.older]))[find.older] : null;
    const decision = decideClosing({ find, digest, meta, older });
    const held = heldNow({ decision, meta, now: now() });
    if (held || decision.passed !== passed) {
      left(held ?? "its reply is not the one decided before", !meta);
      continue;
    }
    const target = { owner, repo, issue_number: number };
    let reached = "label";
    try {
      // First, so an issue whose close went wrong is never closed by a later run.
      await github.rest.issues.addLabels({ ...target, labels: [CLOSED_AS_SETTLED] });
      reached = "comment";
      await github.rest.issues.createComment({ ...target, body: decision.body, request: { retries: 0, signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) } });
      reached = "mark";
      for (let attempt = 1, seen = meta; ; attempt++) {
        try {
          await applyDisposition({ github, owner, repo, issue: { number, state: seen.state, labels: seen.labels.map((name) => ({ name })) }, disposition: decision.disposition });
          break;
        } catch (error) {
          if (error?.status === 403 || error?.status === 429 || attempt === MARK_TRIES) throw error;
          await pause(PAUSE_MS * attempt);
          seen = (await readNow(number)) ?? seen;
        }
      }
      outcomes.push({ number, outcome: "closed", disposition: decision.disposition, failed: false });
    } catch (error) {
      // Whatever went wrong would go wrong for the next one too, and each half-done close is a person's to read.
      stopped = { why: "an earlier close went wrong", failed: true };
      const why = `GitHub answered ${error?.status ?? "nothing in time"}`;
      // It closed all the same: a round lists no closed issue, and its label counts it and names it for a recheck.
      if (reached === "mark" && (await readNow(number).catch(() => null))?.state === "closed") {
        outcomes.push({ number, outcome: "closed", disposition: decision.disposition, failed: true, why: `${why}; its labels may be wrong` });
        await pause(PAUSE_MS);
        continue;
      }
      let handed = true;
      try {
        await github.rest.issues.addLabels({ ...target, labels: [NEEDS_MAINTAINER] });
        owed = true;
        // The local round has it now, and it is no close of GitHub's to count.
        await removeLabel({ github, owner, repo, number, name: CLOSED_AS_SETTLED });
      } catch {
        handed = false;
      }
      outcomes.push({ number, outcome: `${reached} failed`, failed: true, why: `${why}${handed ? "" : "; its labels may be wrong"}` });
    }
    await pause(PAUSE_MS);
  }
  return { outcomes, owed };
}

/** What `closing.mjs` said may close, from the finds and decisions files under `dir`, oldest issue first. */
export function readClosings(dir) {
  const read = (pattern) => (existsSync(dir) ? readdirSync(dir).filter((name) => pattern.test(name)).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8"))) : []);
  const files = read(/^finds(-\d+)?\.json$/);
  const finds = new Map(files.flatMap((file) => file.finds).map((find) => [find.number, find]));
  const digests = new Map(files.flatMap((file) => file.digests).map((digest) => [digest.number, digest]));
  return read(/^closing(-\d+)?\.json$/)
    .flatMap((file) => file.decisions)
    .filter((decision) => decision.close && finds.has(decision.number))
    .sort((a, b) => a.number - b.number)
    .map(({ number, passed }) => ({ find: finds.get(number), digest: digests.get(number), passed }));
}

/** Whether `main` lets GitHub close now; a run that checked out a version with the setting off closes none either. */
export async function closesOnMain(gh, own = GITHUB_CLOSES) {
  if (!own) return false;
  const file = await gh.read(`/{repo}/contents/${SETTING_FILE}?ref=main`);
  return readClosesSetting(Buffer.from(file.content, "base64").toString("utf8"));
}

/** The workflow step: closes what `dir` holds and writes each outcome to `closed.json`. */
export async function closeRun({ github, context, core, dir, temp }) {
  const { owner, repo } = context.repo;
  const gh = gitHubReader({ repository: `${owner}/${repo}`, token: process.env.GITHUB_TOKEN });
  const { outcomes, owed } = await postClosings({ github, gh, owner, repo, closings: readClosings(dir), mainCloses: () => closesOnMain(gh) });
  writeFileSync(join(temp, "closed.json"), `${JSON.stringify({ outcomes }, null, 2)}\n`);
  for (const { number, outcome, disposition, why } of outcomes) core.info(`#${number}: ${outcome}${disposition ? ` as ${disposition}` : ""}${why ? ` (${why})` : ""}`);
  const failed = outcomes.filter((each) => each.failed).length;
  if (failed) core.setFailed(`${failed} of ${outcomes.length} closes went wrong; each is named above.`);
  return { owed };
}
