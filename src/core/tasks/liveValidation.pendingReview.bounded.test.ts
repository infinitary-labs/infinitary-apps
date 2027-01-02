import { acceptedValidation, type LiveValidation } from "@shared/liveValidation";
import { describe, expect, it } from "vitest";
import {
  createEnvironment,
  environmentWriteApproved,
  internalUpload,
  noSurfaceProof,
} from "../../../tests/helpers/liveValidation";
import {
  effectsAwaitingClearance,
  validationCodeClearance,
  validationEffectClearance,
} from "./liveValidation";

/**
 * The rule this bounded check holds: a typed review clears code, an exact
 * effect, a carried write or live proof only once its verdict is settled.
 * The newest review that reads the version (or, for a carried write, the
 * newest review) decides; a pending one clears nothing, and no older clear
 * stands in for it. A review saved before the pending mark existed has no
 * mark and counts as settled.
 *
 * It runs every list of up to three reviews, each at one of two versions,
 * clear or with findings, pending or settled, through each reader.
 */
const v1 = "1111111111111111111111111111111111111111";
const v2 = "2222222222222222222222222222222222222222";

type Entry = { head: string; code: "clear" | "findings"; pending: boolean };

const ENTRIES: Entry[] = [v1, v2].flatMap((head) =>
  (["clear", "findings"] as const).flatMap((code) =>
    [true, false].map((pending) => ({ head, code, pending })),
  ),
);

function lists(length: number): Entry[][] {
  if (length === 0) return [[]];
  return lists(length - 1).flatMap((list) => ENTRIES.map((entry) => [...list, entry]));
}

const CASES = [0, 1, 2, 3].flatMap(lists);

/** The reviews of `state` replaced by `list`, each naming `effects` at the state's current revisions. */
function withReviews(state: LiveValidation, list: Entry[], effects: string[]): LiveValidation {
  const base = state.reviews[0];
  const revision = Math.max(0, ...state.runs.map((run) => run.revision));
  return {
    ...state,
    reviews: list.map((entry, index) => ({
      kind: "review" as const,
      head: entry.head,
      revision,
      code: entry.code,
      ...(entry.code === "findings"
        ? {
            findings: [
              {
                id: "f1",
                severity: "error" as const,
                text: "Broken.",
                action: "auto-fix" as const,
              },
            ],
          }
        : {}),
      coverage: "complete" as const,
      coverageReason: "Covers the ask.",
      effects,
      omitted: [],
      verdict: base?.verdict ?? "inconclusive",
      reason: "Judged.",
      reviewer: "reviewer",
      scenarioRevision: state.scenarioRevision,
      stateRevision: 0,
      at: 100 + index,
      ...(entry.pending ? { pending: true as const } : {}),
    })),
  };
}

/** The rule: the newest entry `decides` picks clears only when it is settled and clear. */
function clears(list: Entry[], decides: (entry: Entry) => boolean): boolean {
  const newest = list.findLast(decides);
  return newest !== undefined && !newest.pending && newest.code === "clear";
}

const label = (list: Entry[]) =>
  list.map((e) => `${e.head.slice(0, 1)}:${e.code}${e.pending ? ":pending" : ""}`).join(",") ||
  "none";

describe("a pending review clears nothing", () => {
  it(`holds for code, effect and live proof across ${CASES.length} review lists`, () => {
    const upload = internalUpload(v2);
    for (const list of CASES) {
      const state = withReviews(noSurfaceProof(v2), list, [upload.id]);
      const expected = clears(list, (entry) => entry.head === v2);
      const name = label(list);
      expect(validationCodeClearance(state, v2) !== undefined, `code ${name}`).toBe(expected);
      expect(validationEffectClearance(state, v2, upload) !== undefined, `effect ${name}`).toBe(
        expected,
      );
      expect(acceptedValidation(state, v2).ready, `proof ${name}`).toBe(expected);
    }
  });

  it(`holds for an approved carried write across ${CASES.length} review lists`, () => {
    const write = createEnvironment(v1);
    const approved = environmentWriteApproved(v1);
    for (const list of CASES) {
      const state = withReviews(approved, list, [write.id]);
      const starts = clears(list, () => true) && clears(list, (entry) => entry.head === v2);
      const waiting = effectsAwaitingClearance(state, v2).some(
        (permission) => permission.request.id === write.id,
      );
      expect(waiting, `write ${label(list)}`).toBe(!starts);
    }
  });
});
