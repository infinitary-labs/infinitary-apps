/**
 * What GitHub's side of intake hands the local round, with no model (docs/outside-intake.md, "The
 * hand-off"): every open issue that carries a hand-off label, in one artifact. `index.json` holds
 * numbers, labels, times and file names alone, since the list step reads it and never an item's
 * words; the digests sit in files of their own, which only a proposer opens.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HANDOFF_LABELS } from "../../intake-labels.mjs";
import { hasCrewReply, newestCrewReply, readMetas } from "./gate.mjs";
import { gitHubReader } from "./github.mjs";

/** One proposer's batch, as a read's ("The list"). */
export const DIGESTS_PER_FILE = 20;

const SOURCE = ".github/workflows/intake-shadow.yml";

/** Whether a run is one whose digests the hand-off may carry: this repository's own, on main. */
export function isSourceRun(run, repository) {
  return (
    String(run.path ?? "").split("@")[0] === SOURCE &&
    run.head_branch === "main" &&
    run.head_repository?.full_name === repository &&
    run.event !== "pull_request"
  );
}

/** The open issues that carry a hand-off label, oldest filed first, with the labels each carries. */
export async function readLabeled(gh) {
  const found = new Map();
  for (const label of HANDOFF_LABELS) {
    const issues = await gh.readAll(`/{repo}/issues?state=open&labels=${encodeURIComponent(label)}&sort=created&direction=asc&per_page=100`);
    for (const issue of issues) {
      if (issue.pull_request) continue;
      const entry = found.get(issue.number) ?? { number: issue.number, createdAt: issue.created_at, labels: [] };
      entry.labels.push(label);
      found.set(issue.number, entry);
    }
  }
  return [...found.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number);
}

/**
 * What GitHub says of an issue now. Its digest predates GitHub's own reply and labels, so a round
 * going by the digest's words would thank the reporter a second time. `sinceCrewReply` stays only
 * while no reply is newer than the act the reader saw; facts GitHub would not give read "unknown".
 */
function factsNow({ actAt, digest }, labels, meta) {
  const { sinceCrewReply, ...rest } = digest;
  if (!meta) return { ...rest, labels, crewRepliedAt: "unknown" };
  const replied = hasCrewReply(meta) ? newestCrewReply(meta) : null;
  const still = replied === null || replied < Date.parse(actAt);
  return {
    ...rest,
    ...(still && sinceCrewReply !== undefined ? { sinceCrewReply } : {}),
    labels: meta.labels,
    crewRepliedAt: replied === null ? null : new Date(replied).toISOString(),
  };
}

/**
 * The artifact's files. `metas` holds GitHub's current facts by number, as the gate reads them.
 * `digests` maps a number to `{actAt, digest}`, the newest one known; an issue with none is listed
 * with no file, so the local round reads it itself.
 */
export function handoffFiles(labeled, digests, metas) {
  const items = [];
  const chunks = [];
  for (const { number, labels } of labeled) {
    const known = digests.get(number);
    if (!known) {
      items.push({ number, labels, actAt: null, file: null });
      continue;
    }
    if (!chunks.length || chunks.at(-1).items.length === DIGESTS_PER_FILE) chunks.push({ items: [] });
    chunks.at(-1).items.push({ actAt: known.actAt, ...factsNow(known, labels, metas[number]) });
    items.push({ number, labels, actAt: known.actAt, file: `digests-${chunks.length}.json` });
  }
  return {
    "index.json": { items },
    ...Object.fromEntries(chunks.map((chunk, i) => [`digests-${i + 1}.json`, chunk])),
  };
}

const jsonUnder = (dir, pattern) => {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => pattern.test(name))
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
};

/**
 * The newest digest of each item, by the act its reader saw, from the source run's digests and the
 * previous hand-off's, so an item handed over days ago keeps its digest while it waits.
 */
export function readDigests({ source, previous }) {
  const digests = new Map();
  const keep = (number, actAt, digest) => {
    const before = digests.get(number);
    if (actAt && (!before || Date.parse(actAt) >= Date.parse(before.actAt))) digests.set(number, { actAt, digest });
  };
  for (const file of [...jsonUnder(previous, /^digests-\d+\.json$/), ...jsonUnder(source, /^digest-\d+\.json$/)])
    for (const { actAt, ...digest } of file.items) keep(digest.number, actAt, digest);
  return digests;
}

async function main() {
  const { values } = parseArgs({ options: { "check-run": { type: "string" }, source: { type: "string" }, previous: { type: "string" }, out: { type: "string" } } });
  const repository = process.env.GITHUB_REPOSITORY;
  const gh = gitHubReader({ repository, token: process.env.GITHUB_TOKEN });
  if (values["check-run"]) {
    if (!/^\d+$/.test(values["check-run"])) throw new Error("--check-run takes a run's id");
    if (!isSourceRun(await gh.read(`/{repo}/actions/runs/${values["check-run"]}`), repository)) throw new Error("That run is not one of this repository's intake runs on main.");
    return;
  }
  if (!values.out) {
    console.error("Usage: handoff.mjs --check-run ID\n       handoff.mjs --source DIR [--previous DIR] --out DIR");
    process.exit(2);
  }
  const labeled = await readLabeled(gh);
  const digests = readDigests(values);
  const metas = await readMetas(gh, labeled.map(({ number }) => number).filter((number) => digests.has(number)));
  const files = handoffFiles(labeled, digests, metas);
  mkdirSync(values.out, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(values.out, name), `${JSON.stringify(content, null, 2)}\n`);
  const { items } = files["index.json"];
  console.log(`Handed over ${items.length} issues, ${items.filter((item) => item.file).length} with a digest.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
