import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import {
  AT,
  answersInTurn,
  change,
  type Host,
  host,
  outsidePull,
  PARSER,
  run,
} from "../../../tests/helpers/combineHost";
import { combine, LEFT_OUT_WORDS } from "./combine";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/dropped-branch-reads.md): each test runs 24 combines on
// real git against a bare host.
vi.setConfig({ testTimeout: 60_000 });

// Intent: outside request #978, a bug being fixed: a dropped connection read as a moved branch.
// As one rule: a change is left out as moved only when its branch really is elsewhere or gone,
// and never carried then, whichever calls to the place the project lives drop.
//
// Bounded check: every set of drops among the first three calls after the default branch's own
// fetch, for a branch at its approved version, one moved past it and one that is gone.
const STATES = ["approved", "moved", "gone"] as const;
const CALLS = [1, 2, 3];
const DROPS = Array.from({ length: 2 ** CALLS.length }, (_, bits) =>
  CALLS.filter((_call, at) => bits & (1 << at)),
);

/** One approved change of the project itself, or a contributor's, and the ref it is read from. */
const ROUTES: Record<string, (at: Host) => { approved: BatchChange; ref: string }> = {
  "a branch of the project": (at) => {
    const approved = change(at, PARSER);
    return { approved, ref: `refs/heads/${approved.branch}` };
  },
  "an outside pull request": (at) => ({
    approved: outsidePull(at).change,
    ref: "refs/pull/7/head",
  }),
};

describe("a change's branch read over a connection that drops", () => {
  it.each(Object.keys(ROUTES))("never reads %s as moved unless it is", async (route) => {
    const outcomes: string[] = [];
    for (const state of STATES) {
      const at = host();
      const { approved, ref } = (ROUTES[route] as (typeof ROUTES)[string])(at);
      if (state === "moved") run(at.bare, "update-ref", ref, run(at.bare, "rev-parse", "main"));
      if (state === "gone") run(at.bare, "update-ref", "-d", ref);
      for (const drops of DROPS) {
        answersInTurn(
          at,
          `case " ${drops.join(" ")} " in *" "$((n))" "*) true;; *) false;; esac`,
          "exit 1",
        );
        const result = await combine({
          repoDir: at.home,
          defaultBranch: "main",
          changes: [approved],
          at: AT,
        }).catch((caught: unknown) => caught as { code?: number });
        const outcome = !("members" in result)
          ? `ended ${result.code}`
          : result.members.length
            ? "carried"
            : (result.leftOut[0]?.reason ?? "missing");
        const allowed =
          state === "approved"
            ? drops.length < 2
              ? ["carried"]
              : ["carried", "ended 128"]
            : [LEFT_OUT_WORDS.moved, ...(drops.length ? ["ended 128"] : [])];
        expect(allowed, `${state}, calls ${drops.join(", ") || "none"} dropped`).toContain(outcome);
        outcomes.push(`${state}: ${outcome}`);
      }
    }
    expect(outcomes).toHaveLength(24);
    // Every outcome the rule allows was reached, so no state passed for want of a drop that bit.
    expect([...new Set(outcomes)].sort()).toEqual([
      "approved: carried",
      "approved: ended 128",
      "gone: ended 128",
      `gone: ${LEFT_OUT_WORDS.moved}`,
      "moved: ended 128",
      `moved: ${LEFT_OUT_WORDS.moved}`,
    ]);
  });
});
