/**
 * What the list step's script prints of who tries each bug (docs/outside-intake.md, "Who tries a
 * bug"), run as a round runs it: no reproduce step for a bug GitHub's machines try or reproduced,
 * and a filed one held. Which bugs those are is tests/intake-github-first.test.ts.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  crew,
  item,
  printedRead,
  saveEmpty,
  saveNoIndexes,
  saveNoneInFlight,
  saveNoPushes,
  saveNoRounds,
} from "./helpers/savedReads";

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("the list step's script", () => {
  const CLI = fileURLToPath(new URL("../scripts/intake/owed-items.mjs", import.meta.url));
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  /** Saves a hand-off made an hour ago, whose index gives each bug its turn. */
  const folder = () => {
    const dir = mkdtempSync(join(tmpdir(), "intake-github-first-"));
    dirs.push(dir);
    const made = Date.now() - HOUR;
    const save = (file: string, fields: string[], body: unknown) =>
      writeFileSync(join(dir, file), printedRead(`/${file}`, fields, body));
    saveNoIndexes(dir);
    save("handoff-run", ["workflow_runs.id"], { total_count: 1, workflow_runs: [{ id: 81 }] });
    save("handoff-artifact", ["artifacts.id"], {
      total_count: 1,
      artifacts: [{ id: 91, expired: false, created_at: iso(made), workflow_run: { id: 81 } }],
    });
    const gitHubs = {
      by: "github",
      startBy: iso(made + 8 * HOUR),
      crewFrom: iso(made + 12 * HOUR),
    };
    const turns = {
      11: gitHubs,
      12: { by: "crew", why: "not-reproduced", from: iso(made), onMac: true },
      13: { by: "nobody" },
      15: gitHubs,
    };
    const items = Object.entries(turns).map(([number, tries]) => ({
      number: Number(number),
      labels: ["needs reproduce"],
      actAt: iso(made),
      file: "digests-1.json",
      tries,
    }));
    writeFileSync(join(dir, "index.json"), JSON.stringify({ items, lab: { off: null } }));
    writeFileSync(join(dir, "handoff-index"), JSON.stringify({ path: join(dir, "index.json") }));
    return { dir, save, made };
  };
  const bug = (number: number, at: number, labels = ["bug", "needs reproduce"]) =>
    item(number, iso(at), { labels, comments: 1 });

  it("says who tries each bug before a proposer files its step", () => {
    const { dir, save, made } = folder();
    const ask = () =>
      run("who-tries", "--dir", dir, "--repo", "example-org/infinitary", "#11", "12", "13", "14");
    expect(ask().match(/issues\/\d+ /g)).toEqual([
      "issues/11 ",
      "issues/12 ",
      "issues/13 ",
      "issues/14 ",
    ]);
    for (const number of [11, 12, 13]) save(`issue-${number}`, ["number"], bug(number, made));
    save("issue-14", ["number"], bug(14, made, ["bug", "needs maintainer"]));
    expect(ask().trim().split("\n")).toEqual([
      `#11: GitHub tries it, until ${iso(made + 12 * HOUR)} at the latest, so file no reproduce step.`,
      "#12: the crew tries it on a Mac, since GitHub did not reproduce it.",
      "#13: GitHub reproduced it, so file no reproduce step.",
      '#14: the crew tries it, since it carries no "needs reproduce", so GitHub never tries it.',
    ]);
  });

  it("lists the crew's bugs, leaves GitHub's out and names the filed steps to hold", () => {
    const { dir, save, made } = folder();
    const bugs = [11, 12, 13, 15];
    save(
      "open-1",
      ["number"],
      bugs.map((number) => bug(number, made - HOUR)),
    );
    save(
      "comments-1",
      ["issue_url"],
      bugs.map((number) => crew(number, iso(made - HOUR / 2))),
    );
    writeFileSync(
      join(dir, "permission-maintainer-1"),
      "status: 200\nok: true\npermission: admin\n",
    );
    saveEmpty(dir, ["closed-1", "closed-timer-1", "pulls-1"]);
    saveNoPushes(dir);
    saveNoneInFlight(dir);
    saveNoRounds(dir);
    const waiting = [11, 13].map((number) => `  INF-${number},open,"Thank and close #${number}"`);
    writeFileSync(
      join(dir, "tasks-waiting-1"),
      ["shown: 2", "total: 2", "tasks[2]{key,status,title}:", ...waiting].join("\n"),
    );
    const out = run("batches", "--dir", dir, "--since", "none today");
    expect(out).toContain(", 1 while GitHub tries them, ");
    expect(out.match(/^(?:Batch|Digest batch).*$/gm)).toEqual([
      "Digest batch, run 81, artifact 91, file digests-1.json: 12",
    ]);
    expect(out).toContain("\nFor the first mate: hold the reproduce steps of #11, #13\n");
  });
});
