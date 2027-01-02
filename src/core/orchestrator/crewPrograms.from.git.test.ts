/**
 * A program's part that starts from other parts' saved work (docs/programs.md, `from`), each part
 * in a real working copy of a real git project.
 *
 * These cases are in a file of their own, apart from crewPrograms.test.ts, for their time: each
 * starts hundreds of gits, and on Linux a start costs about 17 ms more for each GB the test
 * process holds, which grows with every case a file has run.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import { gitIn, PROGRAM_WAIT, programHarness } from "../../../tests/helpers/programHarness";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Each case chains real git through a program: up to 2.5 s on the Linux check's fastest run, so
// five times that rounded up to a whole 5 s (docs/test-cohorts.md, "Budgets").
const COMBINE_BUDGET = 15_000;

// INF-10622 part combine-parts, the captain's Approve and build: a part
// from two or more labels waits for each, starts at the branch work goes
// into and brings each part's saved work in as one commit of its own,
// whichever default-branch version the part began at.
it(
  "combines two parts begun at two default-branch versions into one commit each, leaving out one with nothing saved",
  async () => {
    const h = await programHarness(
      `
    const meter = task("Cap the meter.", { label: "meter" });
    const dial = task("Look over the dial.", { label: "dial" });
    await meter;
    await task("Cap the gauge.", { label: "gauge" });
    await dial;
    return { combined: await task("Combine the caps.", { label: "both", from: ["meter", "gauge", "dial"] }), branch: "both" };
    `,
      4,
      {
        extras: { realWorkspace: true },
        files: {
          "meter.ts": "export const meter = 1;\n",
          "gauge.ts": "export const gauge = 1;\n",
        },
      },
    );
    // The dial's part commits nothing, so it saves nothing to bring in. It starts beside the
    // meter's, not after the gauge's, so its own gits add less to the case's time.
    const [meter, dial] = await Promise.all([h.part(0), h.part(1)]);
    const v1 = gitIn(h.dir, "rev-parse", "main");
    expect(gitIn(meter.worktreeDir, "rev-parse", "HEAD")).toBe(v1);
    writeFileSync(join(meter.worktreeDir, "meter.ts"), "export const meter = 2;\n");
    gitIn(meter.worktreeDir, "commit", "-am", "feat: cap the meter");
    const meterCap = gitIn(meter.worktreeDir, "rev-parse", "HEAD");
    // The default branch moves on before the next part begins.
    writeFileSync(join(h.dir, "readme.md"), "Meter lab.\n");
    gitIn(h.dir, "add", "readme.md");
    gitIn(h.dir, "commit", "-m", "docs: name the lab");
    const v2 = gitIn(h.dir, "rev-parse", "main");
    await h.report(0, "Capped the meter.");
    await h.report(1, "The dial needs no cap.");
    const gauge = await h.part(2);
    expect(gitIn(gauge.worktreeDir, "rev-parse", "HEAD")).toBe(v2);
    writeFileSync(join(gauge.worktreeDir, "gauge.ts"), "export const gauge = 2;\n");
    gitIn(gauge.worktreeDir, "commit", "-am", "feat: cap the gauge");
    const gaugeCap = gitIn(gauge.worktreeDir, "rev-parse", "HEAD");
    await h.report(2, "Capped the gauge.");

    const both = await h.part(3);
    // Both caps are saved home on their kept refs before the combining part starts.
    for (const part of [meter, gauge]) expect(h.tasks.get(part.id)?.workspaceState).toBe("removed");
    const saved = (part: { id: string }) =>
      h.tasks
        .timeline(part.id)
        .map((event) => (event.data as { saved?: { sha?: string } } | null)?.saved?.sha)
        .find(Boolean) as string;
    const [meterSaved, gaugeSaved] = [saved(meter), saved(gauge)];
    // Each save holds that part's own commit.
    expect(gitIn(h.dir, "merge-base", "--is-ancestor", meterCap, meterSaved)).toBe("");
    expect(gitIn(h.dir, "merge-base", "--is-ancestor", gaugeCap, gaugeSaved)).toBe("");
    expect(both.shape?.merge_from).toEqual([meter.key, gauge.key, dial.key]);
    expect(both.shape).not.toHaveProperty("branch_from");
    expect(
      h.tasks.graph
        .blockers(both.id)
        .map((row) => row.id)
        .sort(),
    ).toEqual([meter.id, gauge.id, dial.id].sort());
    // It starts at the branch work goes into as it stands, not at any part's commit.
    expect(gitIn(both.worktreeDir, "rev-parse", "HEAD")).toBe(v2);
    const brief = h.sessions[3]?.promptCalls[0] ?? "";
    expect(brief).toContain(
      `Bring in each part's work in this order, each as one commit of its own that names the part, for example git merge --squash <commit> and then git commit: 1. ${meter.key} "meter": ${meterSaved}; 2. ${gauge.key} "gauge": ${gaugeSaved}.`,
    );
    expect(brief).toContain(
      `Left out, with nothing to bring in: ${dial.key} "dial" closed with no saved work.`,
    );

    // What the brief asks, as a crewmate runs it: each part one commit of its own.
    for (const [commit, subject] of [
      [meterSaved, "feat: bring in the meter's cap"],
      [gaugeSaved, "feat: bring in the gauge's cap"],
    ] as const) {
      gitIn(both.worktreeDir, "merge", "--squash", commit);
      gitIn(both.worktreeDir, "commit", "-m", subject);
    }
    const changed = (rev: string) =>
      gitIn(both.worktreeDir, "diff-tree", "--no-commit-id", "--name-only", "-r", rev);
    expect([changed("HEAD~1"), changed("HEAD")]).toEqual(["meter.ts", "gauge.ts"]);
    expect(gitIn(both.worktreeDir, "rev-parse", "HEAD~2")).toBe(v2);
    expect(readFileSync(join(both.worktreeDir, "meter.ts"), "utf8")).toBe(
      "export const meter = 2;\n",
    );
    expect(readFileSync(join(both.worktreeDir, "gauge.ts"), "utf8")).toBe(
      "export const gauge = 2;\n",
    );
    expect(readFileSync(join(both.worktreeDir, "readme.md"), "utf8")).toBe("Meter lab.\n");
    await h.report(3, "Combined the caps.");
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("done"), PROGRAM_WAIT);
  },
  COMBINE_BUDGET,
);

// INF-10622 part combine-parts: every label in from is waited on as after
// is, a single label included, and a part already dropped when the
// combining part is filed holds nothing to wait for and is left out.
it(
  "waits on a single from part, and combines without waiting on a part dropped before it was filed",
  async () => {
    const h = await programHarness(
      `
    const meter = task("Cap the meter.", { label: "meter" });
    const polish = task("Polish the meter.", { label: "polish", from: "meter" });
    await meter;
    await polish;
    const gauge = await task("Cap the gauge.", { label: "gauge" });
    return { gauge, combined: await task("Combine the caps.", { label: "both", from: ["polish", "gauge"] }), branch: "both" };
    `,
      4,
      { extras: { realWorkspace: true }, files: { "meter.ts": "export const meter = 1;\n" } },
    );
    const meter = await h.part(0);
    const polishFiled = await vi.waitFor(() => {
      const found = h.tasks.graph
        .children(h.program.id)
        .find((child) => child.shape?.program_part?.call === 1);
      if (!found) throw new Error("polish is not filed");
      return found;
    }, PROGRAM_WAIT);
    expect(polishFiled.shape?.branch_from).toBe(meter.key);
    expect(h.tasks.graph.blockers(polishFiled.id).map((row) => row.id)).toEqual([meter.id]);
    writeFileSync(join(meter.worktreeDir, "meter.ts"), "export const meter = 2;\n");
    gitIn(meter.worktreeDir, "commit", "-am", "feat: cap the meter");
    await h.report(0, "Capped the meter.");
    const polish = await h.part(1);
    writeFileSync(join(polish.worktreeDir, "meter.ts"), "export const meter = 3;\n");
    gitIn(polish.worktreeDir, "commit", "-am", "feat: polish the meter");
    await h.report(1, "Polished the meter.");
    const gauge = await h.part(2);
    // The first mate discards the gauge's part while it runs: the script reads null.
    expect(
      (await h.supervisor.settling.settle.settleTaskDetailed(gauge.id, "discard", true)).ok,
    ).toBe(true);
    await vi.waitFor(() => expect(h.tasks.get(gauge.id)?.status).toBe("dropped"), PROGRAM_WAIT);
    await vi.waitFor(
      () => expect(h.tasks.get(polish.id)?.workspaceState).toBe("removed"),
      PROGRAM_WAIT,
    );
    const both = await h.part(3);
    expect(both.shape?.merge_from).toEqual([polish.key, gauge.key]);
    expect(h.tasks.graph.blockers(both.id).map((row) => row.id)).toEqual([polish.id]);
    const brief = h.sessions[3]?.promptCalls[0] ?? "";
    expect(brief).toMatch(new RegExp(`git commit: 1\\. ${polish.key} "polish": [0-9a-f]{40}\\.`));
    expect(brief).toContain(
      `Left out, with nothing to bring in: ${gauge.key} "gauge" was dropped.`,
    );
    await h.report(3, "Combined the caps.");
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("done"), PROGRAM_WAIT);
    expect(h.tasks.latestResult(h.program.id)?.value).toEqual({
      gauge: null,
      combined: "Combined the caps.",
      branch: "both",
    });
  },
  COMBINE_BUDGET,
);

// INF-20218: a retire deletes a part's branch before it records the copy as
// removed, and nothing starts a part again whose start failed for reading in
// between. The first `parts` retires stay in that gap until a start asks to
// wait for them. The answer resolves once each is there; the bell's part keeps
// the next one from starting sooner.
function heldPastTheirBranch(h: Awaited<ReturnType<typeof programHarness>>, parts: number) {
  const gaps = new Map<string, ReturnType<typeof deferred<void>>>();
  const workspace = h.realWorkspace;
  if (!workspace) throw new Error("these parts need working copies of their own");
  const retire = workspace.retireTaskWorktree.bind(workspace);
  vi.spyOn(workspace, "retireTaskWorktree").mockImplementation(async (copy, options) => {
    const retired = await retire(copy, options);
    if ((h.tasks.get(copy.taskId)?.shape?.program_part?.call ?? parts) >= parts) return retired;
    const gap = deferred<void>();
    gaps.set(copy.taskId, gap);
    await gap.promise;
    return retired;
  });
  const closing = h.supervisor.settling.closing;
  const wait = closing.workspaceRetired.bind(closing);
  vi.spyOn(closing, "workspaceRetired").mockImplementation((taskId) => {
    gaps.get(taskId)?.resolve();
    return wait(taskId);
  });
  return () => vi.waitFor(() => expect(gaps.size).toBe(parts), PROGRAM_WAIT);
}

it(
  "combines parts whose branches just went, each at its saved commit or left out with nothing saved",
  async () => {
    const h = await programHarness(
      `
    await task("Cap the meter.", { label: "meter" });
    await task("Look over the dial.", { label: "dial" });
    await task("Ring the bell.", { label: "bell" });
    return { combined: await task("Combine the caps.", { label: "both", from: ["meter", "dial"] }), branch: "both" };
    `,
      4,
      { extras: { realWorkspace: true }, files: { "meter.ts": "export const meter = 1;\n" } },
    );
    const branchesGone = heldPastTheirBranch(h, 2);
    const meter = await h.part(0);
    writeFileSync(join(meter.worktreeDir, "meter.ts"), "export const meter = 2;\n");
    gitIn(meter.worktreeDir, "commit", "-am", "feat: cap the meter");
    const cap = gitIn(meter.worktreeDir, "rev-parse", "HEAD");
    await h.report(0, "Capped the meter.");
    const dial = await h.report(1, "The dial needs no cap.");
    await branchesGone();
    await h.report(2, "Rang the bell.");
    await h.part(3);
    const brief = h.sessions[3]?.promptCalls[0] ?? "";
    const saved = new RegExp(`git commit: 1\\. ${meter.key} "meter": ([0-9a-f]{40})\\.`).exec(
      brief,
    )?.[1];
    expect(gitIn(h.dir, "merge-base", "--is-ancestor", cap, saved ?? "none")).toBe("");
    expect(brief).toContain(
      `Left out, with nothing to bring in: ${dial.key} "dial" closed with no saved work.`,
    );
  },
  COMBINE_BUDGET,
);

it(
  "starts a part at the saved commit of an earlier one whose branch just went",
  async () => {
    const h = await programHarness(
      `
    await task("Cap the meter.", { label: "meter" });
    await task("Ring the bell.", { label: "bell" });
    return await task("Polish the meter.", { from: "meter" });
    `,
      4,
      { extras: { realWorkspace: true }, files: { "meter.ts": "export const meter = 1;\n" } },
    );
    const branchGone = heldPastTheirBranch(h, 1);
    const meter = await h.part(0);
    writeFileSync(join(meter.worktreeDir, "meter.ts"), "export const meter = 2;\n");
    gitIn(meter.worktreeDir, "commit", "-am", "feat: cap the meter");
    const cap = gitIn(meter.worktreeDir, "rev-parse", "HEAD");
    await h.report(0, "Capped the meter.");
    await branchGone();
    await h.report(1, "Rang the bell.");
    const polish = await h.part(2);
    expect(gitIn(polish.worktreeDir, "merge-base", "--is-ancestor", cap, "HEAD")).toBe("");
  },
  COMBINE_BUDGET,
);
