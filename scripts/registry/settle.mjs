/**
 * The registry's writes on a listing pull request or a report (docs/public-ci.md, "The registry"),
 * with no model: `reserve` counts a review against the day's caps before it starts, and `settle`
 * answers once it is done, merging or withdrawing by writing the registry branch alone.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { REGISTRY_LISTING } from "../intake-labels.mjs";
import { dayOf } from "../intake/shadow/list.mjs";
import { fileAt, gitHub } from "./github.mjs";
import {
  AGREEMENT_STATUS,
  changeRefusals,
  commentBody,
  INDEX_PATH,
  indexText,
  isRegistryComment,
  listingPath,
  listingText,
  mergeDecision,
  NEEDS_MAINTAINER,
  quoted,
  readRecord,
  REGISTRY_BRANCH,
  replaceListing,
  reviewRoom,
  verdictFor,
} from "./rules.mjs";

const ITEM = (number) => `/{repo}/issues/${number}`;

async function registryComment(gh, number) {
  return (await gh.all(`${ITEM(number)}/comments?per_page=100`)).find(isRegistryComment) ?? null;
}

/** Writes the one comment on an item: `record` is kept, `words` say where it stands now. */
async function keepComment(gh, number, comment, record, words) {
  const body = commentBody(record, words);
  if (comment?.body === body) return;
  if (comment) await gh.send("PATCH", `/{repo}/issues/comments/${comment.id}`, { body });
  else await gh.send("POST", `${ITEM(number)}/comments`, { body });
}

/** Every review started on `day`, on any item: the caps' ledger is the registry's own comments. */
export async function reviewsOn(gh, day, now = Date.now()) {
  // A day in any zone began less than two days ago; `day` then picks its own.
  const since = new Date(now - 2 * 86_400_000).toISOString();
  const comments = await gh.all(`/{repo}/issues/comments?since=${since}&per_page=100`);
  return comments.filter(isRegistryComment).flatMap((comment) => readRecord(comment.body).reviews).filter((r) => r.day === day);
}

/** A pull request still the registry's to act on, or null: no job touches one based on another branch. */
async function registryPull(gh, number) {
  const pull = await gh.get(`/{repo}/pulls/${number}`);
  return pull.state === "open" && pull.base.ref === REGISTRY_BRANCH ? pull : null;
}

/**
 * Before a review: "review" once it is counted, "reused" when this version already has its verdict,
 * "wait" when the day's cap is spent. A report's version is the listed commit it reads again.
 */
export async function reserve({ gh, kind, number, checked, day }) {
  if (kind === "pull") {
    if (!(await registryPull(gh, number))) return "leave";
    await gh.send("POST", `${ITEM(number)}/labels`, { labels: [REGISTRY_LISTING] });
  }
  const comment = await registryComment(gh, number);
  const record = readRecord(comment?.body);
  const given = verdictFor(record, checked.head);
  if (given && given !== "check-refused") return "reused";
  const room = reviewRoom(await reviewsOn(gh, day), { author: checked.author, day });
  if (!room.ok) {
    await keepComment(gh, number, comment, record, `Waiting for its review: ${room.why} It starts by itself once there is room.`);
    return "wait";
  }
  record.reviews.push({ day, author: checked.author, head: checked.head });
  await keepComment(gh, number, comment, record, "Its review is running.");
  return "review";
}

/** Pauses between attempts when another listing merged first; a count, never a wait for time. */
const ATTEMPTS = 5;

/**
 * One commit on the registry branch, never another: the files `change` answers from the branch's
 * own state, on top of its newest commit. Losing a race reads that newer state and asks again.
 */
export async function commitRegistry(gh, { message, parents = [], change }) {
  for (let attempt = 1; ; attempt++) {
    const at = (await gh.get(`/{repo}/git/ref/heads/${REGISTRY_BRANCH}`)).object.sha;
    const files = await change(at);
    if (!files) return false;
    const base = (await gh.get(`/{repo}/git/commits/${at}`)).tree.sha;
    const tree = await gh.send("POST", "/{repo}/git/trees", {
      base_tree: base,
      tree: files.map((file) => ({ mode: "100644", type: "blob", ...file })),
    });
    const commit = await gh.send("POST", "/{repo}/git/commits", { message, tree: tree.sha, parents: [at, ...parents] });
    try {
      await gh.send("PATCH", `/{repo}/git/refs/heads/${REGISTRY_BRANCH}`, { sha: commit.sha, force: false });
      return true;
    } catch (error) {
      if (error.status !== 422 || attempt >= ATTEMPTS) throw error;
    }
  }
}

export async function indexAt(gh, ref) {
  const file = await fileAt(gh, INDEX_PATH, ref);
  if (!file) throw new Error(`The ${REGISTRY_BRANCH} branch holds no ${INDEX_PATH}`);
  return JSON.parse(file.text).listings;
}

async function merge(gh, pull, listing) {
  const path = listingPath(listing.id);
  let refusals = [];
  const merged = await commitRegistry(gh, {
    message: `List ${listing.id} ${listing.versions.at(-1).version} (#${pull.number})`,
    // With the author's commit as a parent, GitHub reads the pull request as merged.
    parents: [pull.head.sha],
    change: async (at) => {
      const file = await fileAt(gh, path, pull.head.sha);
      const before = await fileAt(gh, path, at);
      // Judged against the branch as it is now: another pull request may have listed this id since.
      refusals = changeRefusals({
        id: listing.id,
        listing: JSON.parse(file.text),
        before: before ? JSON.parse(before.text) : null,
        author: pull.user.login,
      });
      if (refusals.length > 0) return null;
      return [
        { path, sha: file.sha },
        { path: INDEX_PATH, content: indexText(replaceListing(await indexAt(gh, at), JSON.parse(file.text))) },
      ];
    },
  });
  return merged ? [] : refusals;
}

const bullets = (why) => why.map((each) => `- ${each}`).join("\n");

/**
 * A listing pull request's answer. `checked` is the check job's reading, and `review` the review
 * job's, or null where none ran.
 */
export async function settlePull({ gh, number, checked, review }) {
  const pull = await registryPull(gh, number);
  if (!pull) return "leave";
  const comment = await registryComment(gh, number);
  const record = readRecord(comment?.body);
  const say = async (words, verdict) => {
    if (verdict) record.verdicts = [...record.verdicts.filter((v) => v.head !== checked.head), { head: checked.head, result: verdict }];
    await keepComment(gh, number, comment, record, words);
  };
  if (checked.head !== pull.head.sha) return "leave";
  if (checked.action === "refused") {
    await gh.send("POST", `${ITEM(number)}/labels`, { labels: [REGISTRY_LISTING] });
    // A review's verdict on this version stands; a check's refusal is judged again on the next event.
    const given = verdictFor(record, checked.head);
    await say(`Not listed:\n${bullets(checked.why)}`, !given || given === "check-refused" ? "check-refused" : undefined);
    return "refused";
  }
  const recorded = verdictFor(record, checked.head);
  const given = recorded && recorded !== "check-refused" ? recorded : review?.result;
  if (given === "refused") {
    // A recorded refusal's comment already gives its reason.
    if (recorded !== "refused")
      await say(
        `Not listed: the review refused this version. ${quoted(review.reason)}\nA new version is reviewed again; to ask a maintainer to look, reply with /appeal.`,
        "refused",
      );
    return "refused";
  }
  if (given !== "pass") {
    // No review was counted, so the comment already says why it waits.
    if (!review) return "wait";
    await say(`Not listed yet: the review could not run (${quoted(review.reason)}). It is tried again by itself.`);
    return "wait";
  }
  const statuses = await gh.all(`/{repo}/commits/${checked.head}/statuses?per_page=100`);
  const agreement = statuses.find((status) => status.context === AGREEMENT_STATUS)?.state;
  const passed = { head: checked.head, result: "pass" };
  const decision = mergeDecision({ pull, check: passed, review: passed, agreement });
  if (decision !== "merge") {
    await say("Passed its check and review. It lists once the Contributor License Agreement check passes.", "pass");
    return decision;
  }
  // Recorded before the merge: a merge that fails is tried again without another review.
  record.verdicts = [...record.verdicts.filter((v) => v.head !== checked.head), passed];
  const refusals = await merge(gh, pull, checked.listing);
  if (refusals.length > 0) {
    await say(`Not listed:\n${bullets(refusals)}`, "pass");
    return "refused";
  }
  await say("Listed.", "pass");
  return "merged";
}

/** A report's answer: only a harmful verdict withdraws, and a withdrawal only marks the listing. */
export async function settleReport({ gh, number, checked, review }) {
  const comment = await registryComment(gh, number);
  const record = readRecord(comment?.body);
  const say = async (words, result) => {
    if (result) record.verdicts = [...record.verdicts, { head: checked.head, result }];
    await keepComment(gh, number, comment, record, words);
  };
  const forMaintainer = () => gh.send("POST", `${ITEM(number)}/labels`, { labels: [NEEDS_MAINTAINER] });
  if (checked.action === "refused") {
    await forMaintainer();
    await say(`A maintainer reads this report:\n${bullets(checked.why)}`, "unsure");
    return "maintainer";
  }
  if (!review) return "wait";
  if (review.result === "unavailable") {
    await say(`The review could not run (${quoted(review.reason)}). It is tried again by itself.`);
    return "wait";
  }
  if (review.result === "harmful") {
    const id = checked.listing.id;
    await commitRegistry(gh, {
      message: `Withdraw ${id} as harmful (#${number})`,
      change: async (at) => {
        const listings = await indexAt(gh, at);
        const listed = listings.find((each) => each.id === id);
        if (!listed || listed.withdrawn?.reason === "harmful") return null;
        const withdrawn = { ...listed, withdrawn: { reason: "harmful" } };
        return [
          { path: listingPath(id), content: listingText(withdrawn) },
          { path: INDEX_PATH, content: indexText(replaceListing(listings, withdrawn)) },
        ];
      },
    });
    await forMaintainer();
    await say(`Withdrawn as harmful. ${quoted(review.reason)}\nA maintainer takes a second look.`, "harmful");
    return "withdrawn";
  }
  if (review.result === "not-harmful") {
    await say(`The review found no harm in the listed files. ${quoted(review.reason)}`, "not-harmful");
    await gh.send("PATCH", ITEM(number), { state: "closed", state_reason: "not_planned" });
    return "kept";
  }
  await forMaintainer();
  await say(`The review is not sure, so nothing changes. A maintainer reads this report. ${quoted(review.reason)}`, "unsure");
  return "maintainer";
}

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { pull: { type: "string" }, report: { type: "string" }, dir: { type: "string" } },
  });
  const [step] = positionals;
  const number = Number(values.pull || values.report);
  if (!["reserve", "settle"].includes(step) || !number || !values.dir) {
    console.error("Usage: settle.mjs reserve|settle --pull N|--report N --dir DIR");
    process.exit(2);
  }
  const gh = gitHub({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  const kind = values.pull ? "pull" : "report";
  const checked = readJson(join(values.dir, "check.json"));
  // A review's verdict is one of the words ./review.mjs writes; its file is absent when none ran.
  const review =
    readJson(join(values.dir, "review.json")) ??
    (process.env.REVIEW_JOB === "failure" ? { result: "unavailable", reason: "the review job failed" } : null);
  if (!checked || checked.action === "done") return console.log(`Nothing to do: ${checked?.why ?? "no check"}.`);
  // The check job holds the listing for review; the merge reads the listing from GitHub again.
  const listing = readJson(join(values.dir, "input.json"))?.listing;
  if (step === "reserve") {
    const go = checked.action === "review" ? await reserve({ gh, kind, number, checked, day: dayOf(Date.now()) }) : "leave";
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `go=${go}\n`);
    return console.log(go);
  }
  const settle = kind === "pull" ? settlePull : settleReport;
  console.log(await settle({ gh, number, checked: { ...checked, listing }, review }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
