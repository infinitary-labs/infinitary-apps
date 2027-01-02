/**
 * Tells an outside reporter what the crew's test of their bug found, with no model
 * (docs/outside-intake.md, "Told on GitHub"). Whoever tested the bug starts intake-result.yml with the
 * typed result; this fills the page's fixed reply, posts it once as this repository's workflow
 * account and applies its mark.
 *
 * The issue is read again just before the post and judged from that alone. The run passes only when
 * the reply is on the issue, so a result it leaves to the crew fails it with the reason, and a second
 * start for a result already told passes and posts nothing.
 */

import { isRegistryItem, ACCEPTED, PR_WELCOME, RELEASED, WAITING } from "../intake-labels.mjs";
import { applyDisposition, DISPOSITIONS } from "../triage-mark.mjs";
import { checkDraft, renderResult, RESULTS } from "./draft-check.mjs";
import { GITHUB_TELLS_RESULTS, readTellsSetting, SETTING_FILE } from "./sending.mjs";
import { gitHubReader } from "./shadow/github.mjs";
import { permissionReader, readItem } from "./thank-yous.mjs";

const PAUSE_MS = 1_000;
/** A post still unanswered then may have landed, so it is never sent again. */
const WRITE_TIMEOUT_MS = 60_000;
const LABEL_TRIES = 3;
const MOST_VERSIONS = 4;
const MOST_STEPS = 8;

const SYSTEMS = ["macOS", "Windows", "Linux", "iPhone", "iPad", "Android"];
const TAG_RE = /^(?:(?:phone-|android-)?v)?\d+\.\d+\.\d+(?:-alpha\.\d+)?$/;
const MAIN_RE = /^main(?:(?: at)? ([0-9a-f]{7,40}))?$/;
/** A step tried, as plain words: no character that makes a link, a mention, a reference or markup. */
const STEP_RE = /^\p{L}[\p{L}\p{N} .,;:'"()/%+&=?!-]{2,199}$/u;
/** What those characters can still spell that GitHub links, or that names a place or a task of the crew's own. */
const NOT_PUBLIC_RE = /\/\/|\bwww\.|\/(?:Users|home)\/|\b(?:INF|GH)-\d/i;

/** What a start left unsaid or may not say; its message goes to whoever started it. */
class Refused extends Error {}
const refuse = (why) => {
  throw new Refused(why);
};

const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const split = (text, by) => String(text ?? "").split(by).map((part) => part.trim()).filter(Boolean);

/** The typed result of one start's inputs, each given as text; anything the page does not name is refused. */
export function readResult(inputs) {
  const unknown = Object.keys(inputs).filter((name) => !["issue", "outcome", "versions", "systems", "steps"].includes(name));
  if (unknown.length) refuse(`A result has no ${unknown.join(" or ")}.`);
  if (!/^[1-9]\d{0,8}$/.test(inputs.issue ?? "")) refuse("Name the issue by its number alone.");
  const { outcome } = inputs;
  if (!Object.hasOwn(RESULTS, outcome ?? "")) refuse(`The outcome is one of ${Object.keys(RESULTS).join(", ")}.`);
  const versions = split(inputs.versions, ",");
  if (!versions.length || versions.length > MOST_VERSIONS || !versions.every((version) => TAG_RE.test(version) || MAIN_RE.test(version)))
    refuse(`Name 1 to ${MOST_VERSIONS} versions with commas between them, each a release's tag, "main" or "main at COMMIT".`);
  const systems = split(inputs.systems, ",");
  if (!systems.every((system) => SYSTEMS.includes(system))) refuse(`Name systems with commas between them, each one of ${SYSTEMS.join(", ")}.`);
  const steps = split(inputs.steps, /\r?\n/);
  if (outcome !== "not-reproduced" && steps.length) refuse("Only a result that did not reproduce names the steps tried.");
  if (outcome === "not-reproduced" && (!steps.length || steps.length > MOST_STEPS)) refuse(`Name 1 to ${MOST_STEPS} steps tried, one on each line.`);
  const odd = steps.find((step) => !STEP_RE.test(step) || NOT_PUBLIC_RE.test(step));
  if (odd !== undefined) refuse(`A step is 3 to 200 plain characters that start with a letter, with no link, mention, markup, path or task key: ${odd}`);
  return { number: Number(inputs.issue), outcome, versions: [...new Set(versions)], systems: [...new Set(systems)], steps };
}

/** Where a result ran, as its reply says it. */
export const placeOf = ({ versions, systems }) => `${listed(versions)}${systems.length ? `, on ${listed(systems)}` : ""}`;

/** Refuses a version this project never had, which a slip of the hand would tell the reporter. */
async function checkVersions(gh, versions) {
  for (const version of versions) {
    const commit = MAIN_RE.exec(version)?.[1];
    if (!commit && version.startsWith("main")) continue;
    try {
      await gh.read(commit ? `/{repo}/commits/${commit}` : `/{repo}/git/ref/tags/${/^\d/.test(version) ? "v" : ""}${version}`);
    } catch (error) {
      if (error?.status === 404 || error?.status === 422) refuse(`This project has no version ${version}.`);
      throw error;
    }
  }
}

const TAKEN = [ACCEPTED, PR_WELCOME, RELEASED, WAITING];

/**
 * What to do with an issue as `readItem` has it: `tell`, `mark` for a reply that landed without its
 * label, `told`, or `crew` with why a round answers instead.
 */
export function judgeResult({ item, outcome }) {
  const crew = (why) => ({ do: "crew", why });
  const disposition = RESULTS[outcome];
  if (item.kind !== "issue") return crew("it is a pull request");
  if (isRegistryItem(item.labels)) return crew("the registry answers it");
  if (!item.outside) return crew("its author is not from outside");
  if (item.state !== "open") return crew("it is closed");
  if (item.locked) return crew("its conversation is locked");
  const last = item.comments.at(-1);
  if (!item.comments.some((each) => each.crew)) return crew("the crew has not replied to it yet");
  if (!last.crew) return crew("someone outside wrote after the crew's last reply");
  if (last.mark === disposition) return { do: DISPOSITIONS[disposition].add.every((name) => item.labels.includes(name)) ? "told" : "mark" };
  // Only a question its reporter has since answered leaves this result owed; any other mark is an answer it would change.
  if (item.comments.some((each) => each.mark && each.mark !== "needs-info")) return crew("it already has an answer, which this result would change");
  const asked = item.comments.findLastIndex((each) => each.mark);
  if (asked >= 0 && item.comments.slice(asked).every((each) => each.crew)) return crew("its reporter has not answered the crew's question yet");
  const label = TAKEN.find((name) => item.labels.includes(name));
  if (label) return crew(`it is labeled ${label}`);
  return { do: "tell" };
}

/** The result's whole reply, checked; it throws when draft-check.mjs refuses it. */
export function draftResult({ result, item, repository }) {
  const on = placeOf(result);
  const draft = renderResult({ outcome: result.outcome, author: item.author, on, steps: result.steps, repo: repository });
  const check = checkDraft({
    draft,
    ...(item.author === null ? { fromDiscord: true } : { author: item.author }),
    itemKind: "issue",
    bug: true,
    labels: item.labels,
    repo: repository,
    ...(result.outcome === "reproduced-not-taken" ? { reproducedOn: on } : {}),
  });
  if (!check.ok) refuse(`Its reply fails draft-check: ${check.problems.map((problem) => problem.message).join(" ")}`);
  return draft;
}

/**
 * Tells one result. `github` is actions/github-script's client, used for writes alone, `gh` a
 * `gitHubReader`, `starters` every account that started the run or ran it again, and `mainSetting`
 * reads main's setting now. Returns `{ told, outcome, why? }`; `told` says the reply is on the issue.
 */
export async function tellResult({ github, gh, owner, repo, inputs, starters, canWrite, mainSetting, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const left = (why) => ({ told: false, outcome: "left to the crew", why });
  let draft;
  let item;
  let step;
  let result;
  try {
    result = readResult(inputs);
    for (const login of starters) if (!login || !(await canWrite(login))) refuse(`${login || "Nobody"} cannot write to this project.`);
    await checkVersions(gh, result.versions);
    if (!(await mainSetting())) refuse("GITHUB_TELLS_RESULTS is off on main.");
    item = await readItem(gh, result.number, canWrite);
    step = judgeResult({ item, outcome: result.outcome });
    if (step.do === "crew") return left(step.why);
    if (step.do === "told") return { told: true, outcome: "already told, so nothing was posted" };
    if (step.do === "tell") draft = draftResult({ result, item, repository: `${owner}/${repo}` });
  } catch (error) {
    if (error instanceof Refused) return left(error.message);
    throw error;
  }
  if (draft) {
    try {
      await github.rest.issues.createComment({ owner, repo, issue_number: result.number, body: draft, request: { retries: 0, signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) } });
    } catch (error) {
      return { told: false, outcome: "post failed", why: `GitHub answered ${error?.status ?? "nothing in time"}; start it again, which posts nothing when the reply landed` };
    }
  }
  const issue = { number: result.number, state: item.state, labels: item.labels.map((name) => ({ name })) };
  for (let attempt = 1; ; attempt++) {
    try {
      await applyDisposition({ github, owner, repo, issue, disposition: RESULTS[result.outcome] });
      return { told: true, outcome: draft ? "told" : "its mark applied" };
    } catch (error) {
      if (attempt === LABEL_TRIES) return { told: false, outcome: "its mark not applied", why: `GitHub answered ${error?.status ?? "nothing in time"}; start it again, which applies only the mark` };
      await pause(PAUSE_MS * attempt);
    }
  }
}

/** The workflow step: it says what it did, and fails unless the reply is on the issue. */
export async function resultRun({ github, context, core, inputs, on = GITHUB_TELLS_RESULTS }) {
  const { owner, repo } = context.repo;
  const gh = gitHubReader({ repository: `${owner}/${repo}`, token: process.env.GITHUB_TOKEN });
  const mainSetting = async () => {
    const file = await gh.read(`/{repo}/contents/${SETTING_FILE}?ref=main`);
    return on && readTellsSetting(Buffer.from(file.content, "base64").toString("utf8"));
  };
  const starters = [...new Set([context.actor, process.env.GITHUB_TRIGGERING_ACTOR])];
  const { told, outcome, why } = await tellResult({ github, gh, owner, repo, inputs, starters, canWrite: permissionReader(gh), mainSetting });
  const line = `#${inputs.issue}: ${outcome}${why ? ` (${why})` : ""}`;
  if (told) core.notice(line);
  else core.setFailed(line);
}
