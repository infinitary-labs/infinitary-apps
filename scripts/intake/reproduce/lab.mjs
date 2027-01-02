/**
 * What this repository's side reads of the reproduce lab (docs/outside-intake.md, "Reproduced on
 * GitHub"): its newest results and whether its workflow was turned off. `--news` says whether the
 * newest hand-off already told all a round needs of it, so a hand-off, and with it a local round,
 * starts only for news.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { apiHeaders, gitHubReader } from "../shadow/github.mjs";
import { newestArtifact } from "../shadow/newest-artifact.mjs";

export const LAB = "infinitary-labs/reproduce-lab";
export const LAB_WORKFLOW = "reproduce.yml";

/**
 * The newest results artifact's id and why the lab is off, or null. "idle" is GitHub's own doing: it
 * turns a public repository's timer off after 60 days with no commit. Anything else is a pause.
 */
export async function labState(gh) {
  const { state } = await gh.read(`/{repo}/actions/workflows/${LAB_WORKFLOW}`);
  return { off: state === "active" ? null : state === "disabled_inactivity" ? "idle" : "paused", artifact: (await newestArtifact(gh, "reproduce-results", LAB_WORKFLOW))?.id ?? null };
}

/**
 * Whether the newest hand-off is behind: the lab went off or on again, holds a counted reproduction
 * of an issue that hand-off lists and tells no such time of, or ended a try of a bug that hand-off
 * still gives GitHub; or GitHub's time with such a bug passed, which makes it the crew's
 * (who-tries.mjs).
 */
export function hasNews({ index, entries, off, now = Date.now() }) {
  if (off !== (index?.lab?.off ?? null)) return true;
  const items = index?.items ?? [];
  if (items.some(({ tries }) => tries?.by === "github" && now >= Date.parse(tries.crewFrom))) return true;
  const told = new Map(items.map((item) => [`${item.number} ${item.actAt}`, item]));
  return entries.some((entry) => {
    const item = told.get(`${entry.number} ${entry.actAt}`);
    if (item?.tries?.by === "github") return true;
    return item !== undefined && entry.status === "reproduced" && !(Date.parse(entry.endedAt) <= Date.parse(item.reproducedAt));
  });
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" }, news: { type: "string" } } });
  const token = process.env.GITHUB_TOKEN;
  mkdirSync(values.out, { recursive: true });
  const { off, artifact } = await labState(gitHubReader({ repository: LAB, token }));
  if (artifact) {
    // The answer is a redirect to the file's own address, which takes no GitHub token.
    const zip = await fetch(`https://api.github.com/repos/${LAB}/actions/artifacts/${artifact}/zip`, { headers: apiHeaders(token) });
    if (!zip.ok) throw new Error(`GitHub answered ${zip.status} to the lab's results`);
    writeFileSync(join(values.out, "results.zip"), Buffer.from(await zip.arrayBuffer()));
    execFileSync("unzip", ["-q", "-o", join(values.out, "results.zip"), "-d", values.out]);
  }
  writeFileSync(join(values.out, "state.json"), `${JSON.stringify({ off })}\n`);
  if (values.news === undefined) return;
  const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
  const news = hasNews({ index: read(values.news), entries: read(join(values.out, "results.json"))?.entries ?? [], off });
  console.log(news ? "The lab holds news." : "The lab holds nothing new.");
  if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `news=${news}\n`, { flag: "a" });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
