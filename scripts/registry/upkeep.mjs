/**
 * The registry's upkeep, with no model (docs/public-ci.md, "The registry"): starting again what
 * waits, marking listings whose repository or commit is gone, and an author's appeal.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { LISTING_REPORT } from "../intake-labels.mjs";
import { dayOf } from "../intake/shadow/list.mjs";
import { fileAt, gitHub } from "./github.mjs";
import {
  AGREEMENT_STATUS,
  INDEX_PATH,
  indexText,
  isRegistryComment,
  listingPath,
  listingText,
  NEEDS_MAINTAINER,
  readRecord,
  REGISTRY_BRANCH,
  reviewRoom,
  verdictFor,
} from "./rules.mjs";
import { commitRegistry, indexAt, reviewsOn } from "./settle.mjs";

const WORKFLOW = "registry.yml";

/** Starts the registry's workflow again for each listing pull request and report still waiting. */
export async function sweep({ gh, day }) {
  const reviews = await reviewsOn(gh, day);
  const started = [];
  const record = async (number) =>
    readRecord((await gh.all(`/{repo}/issues/${number}/comments?per_page=100`)).find(isRegistryComment)?.body);
  const start = async (inputs) => {
    await gh.send("POST", `/{repo}/actions/workflows/${WORKFLOW}/dispatches`, { ref: "main", inputs });
    started.push(inputs);
  };
  for (const pull of await gh.all(`/{repo}/pulls?state=open&base=${REGISTRY_BRANCH}&per_page=100`)) {
    const verdict = verdictFor(await record(pull.number), pull.head.sha);
    if (verdict === "pass") {
      const statuses = await gh.all(`/{repo}/commits/${pull.head.sha}/statuses?per_page=100`);
      if (statuses.find((status) => status.context === AGREEMENT_STATUS)?.state === "success")
        await start({ pull: String(pull.number) });
    } else if (!verdict && reviewRoom(reviews, { author: pull.user.id, day }).ok) {
      await start({ pull: String(pull.number) });
    }
  }
  const reports = await gh.all(`/{repo}/issues?state=open&labels=${encodeURIComponent(LISTING_REPORT)}&per_page=100`);
  for (const issue of reports) {
    if (issue.pull_request || (await record(issue.number)).verdicts.length > 0) continue;
    if (reviewRoom(reviews, { author: issue.user.id, day }).ok) await start({ report: String(issue.number) });
  }
  return started;
}

/**
 * Whether the repository's clone holds the commit, as the app's add fetches it; null when the clone
 * itself failed, which says nothing about the commit.
 */
export async function commitServed(address, commit) {
  const run = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), "infinitary-registry-"));
  // A partial clone would otherwise fetch a missing commit from the server by its id.
  const env = { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
  try {
    try {
      await run("git", ["clone", "--quiet", "--bare", "--filter=tree:0", "--", address, dir], { env, timeout: 120_000 });
    } catch {
      return null;
    }
    try {
      await run("git", ["-C", dir, "cat-file", "-e", `${commit}^{commit}`], { env });
      return true;
    } catch {
      return false;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Marks every listing whose repository or newest commit GitHub no longer serves, and rebuilds the index. */
export async function markGone({ gh, served = commitServed }) {
  const listed = await indexAt(gh, REGISTRY_BRANCH);
  const gone = new Set();
  for (const listing of listed) {
    if (listing.withdrawn) continue;
    const repository = await gh.find(`/repositories/${listing.repositoryId}`);
    if (!repository || repository.private) gone.add(listing.id);
    else if ((await served(listing.repository, listing.versions.at(-1).commit)) === false) gone.add(listing.id);
  }
  if (gone.size === 0) return [];
  await commitRegistry(gh, {
    message: `Mark ${[...gone].join(", ")} as gone`,
    change: async (at) => {
      const listings = (await indexAt(gh, at)).map((listing) =>
        gone.has(listing.id) && !listing.withdrawn ? { ...listing, withdrawn: { reason: "gone" } } : listing,
      );
      return [
        ...listings
          .filter((listing) => gone.has(listing.id))
          .map((listing) => ({ path: listingPath(listing.id), content: listingText(listing) })),
        { path: INDEX_PATH, content: indexText(listings) },
      ];
    },
  });
  return [...gone];
}

/** An author's "/appeal" on their own listing pull request brings it to a maintainer. */
export async function appeal({ gh, number, commenter, body }) {
  if (body.trim() !== "/appeal") return false;
  const pull = await gh.get(`/{repo}/pulls/${number}`);
  if (pull.base.ref !== REGISTRY_BRANCH || pull.user.id !== commenter) return false;
  await gh.send("POST", `/{repo}/issues/${number}/labels`, { labels: [NEEDS_MAINTAINER] });
  return true;
}

async function main() {
  const gh = gitHub({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  const [step] = process.argv.slice(2);
  if (step === "sweep") console.log(JSON.stringify(await sweep({ gh, day: dayOf(Date.now()) })));
  else if (step === "gone") console.log(JSON.stringify(await markGone({ gh })));
  else if (step === "appeal")
    console.log(
      await appeal({
        gh,
        number: Number(process.env.ITEM),
        commenter: Number(process.env.COMMENTER),
        body: process.env.COMMENT ?? "",
      }),
    );
  else {
    console.error("Usage: upkeep.mjs sweep|gone|appeal");
    process.exit(2);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
