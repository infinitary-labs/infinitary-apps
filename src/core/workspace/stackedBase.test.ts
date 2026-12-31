import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "./git";
import { stackedBase } from "./stackedBase";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/own-change-lines.md): real git in a folder of its own.
vi.setConfig({ testTimeout: 15_000 });

const installed = vi.hoisted(() => ({ old: false }));
vi.mock("./gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gitProcess")>();
  return {
    ...real,
    runGitProcess: (...[file, args, options]: Parameters<typeof real.runGitProcess>) => {
      const refused = installed.old && args.includes("merge-tree") && args.includes("-X");
      // Git exits 129 on an option it does not know, as `merge-tree -X` is before 2.43.
      return real.runGitProcess(
        file,
        refused ? args.map((arg) => (arg === "-X" ? "--not-an-option" : arg)) : args,
        options,
      );
    },
  };
});
afterEach(() => {
  installed.old = false;
});

it.each([
  ["a git that settles a clash", false],
  ["a git before 2.43", true],
])(
  "keeps a version that clashes with the default branch out of the change's own work, beside one that holds that branch: %s",
  async (_, old) => {
    const repo = scratchDir("infinitary-stacked-base-");
    const run = (...args: string[]) =>
      git(repo, ["-c", "user.name=Ada Park", "-c", "user.email=ada.park@example.com", ...args]);
    const commit = async (title: string, files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) writeFileSync(join(repo, file), text);
      await run("add", "--all");
      await run("commit", "--quiet", "-m", title);
      return run("rev-parse", "HEAD");
    };
    await run("init", "--quiet", "--initial-branch=main");
    const start = await commit("chore: start", { "unit.csv": "kWh\n" });
    await run("switch", "--quiet", "-c", "inf/dates");
    const dates = await commit("feat(dates): add dates", {
      "unit.csv": "MWh\n",
      "dates.csv": "November\n",
    });
    await run("switch", "--quiet", "main");
    const fork = await commit("fix(unit): name the unit", { "unit.csv": "GWh\n" });
    await run("switch", "--quiet", "-c", "inf/legend");
    const legend = await commit("feat(legend): add a legend", { "legend.csv": "Nov\n" });
    // The change is built on both, and took the dates' unit where the two clash.
    await run("switch", "--quiet", "-c", "inf/export");
    await run("merge", "--quiet", "-X", "theirs", "--no-edit", dates);
    const head = await commit("feat(export): add an export", { "export.csv": "47\n" });
    expect(await run("merge-base", dates, fork)).toBe(start);

    installed.old = old;
    const { marked } = await stackedBase(repo, {
      head,
      main: fork,
      fork,
      on: [{ head: dates }, { head: legend }],
    });

    const own = await run("diff", "--name-only", marked, head);
    expect(own.split("\n")).toEqual(["export.csv", "unit.csv"]);
  },
);
