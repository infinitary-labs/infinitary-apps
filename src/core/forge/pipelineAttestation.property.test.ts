import type { LiveValidationSummary } from "@shared/liveValidationSummary";
import { describe, expect, it } from "vitest";
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import {
  NO_MISTAKES_ATTESTATION_PREFIX,
  NO_MISTAKES_SIGNATURE,
  neutralizePipelineAttestation,
  readPipelineAttestation,
  replacePipelineAttestation,
} from "./pipelineAttestation";

// Intent: formal verification of in-place Careful review record refresh (Rules 1 and 2).
// Rule 1: For every live pull request description holding at most one valid Infinitary
// Careful review record (with any line endings, prose, HTML, Markdown, native GitHub
// attachments, or escaped attestation comments around it), replacePipelineAttestation
// leaves every byte outside the review record unchanged, produces a description accepted
// by both readPipelineAttestation and scripts/careful-review-check.mjs at the exact head
// and live-validation summary (and rejected at another head), and is idempotent.
// Rule 2: For every live pull request description with an unclosed review record comment,
// more than one review record comment, unreadable JSON inside the comment, or a review
// record whose producer is not "infinitary", replacePipelineAttestation throws.

const SEED = 0x101a01;
const CASES = 2_000;
const HEX = "0123456789abcdef";
const VERDICTS = ["go", "no-go", "inconclusive", "no-surface"] as const;
const EOLS = ["\n", "\r\n", "\r"] as const;

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const pick = <T>(next: () => number, items: readonly T[]): T =>
  items[Math.floor(next() * items.length)] as T;

function sha(next: () => number): string {
  let out = "";
  for (let i = 0; i < 40; i++) out += HEX[Math.floor(next() * 16)];
  return out;
}

const FRAGMENTS = [
  "",
  "## Why",
  "Rebased onto main without changing the story.",
  '<img width="1280" alt="Before" src="https://github.com/user-attachments/assets/11111111-1111-4111-8111-111111111111" />',
  "![After](https://github.com/user-attachments/assets/22222222-2222-4222-8222-222222222222)",
  "https://github.com/user-attachments/assets/33333333-3333-4333-8333-333333333333",
  "Unicode: café, 日本語, plain - dash, &amp; entities",
  "<!-- regular html comment -->",
  '<!-- no-mistakes-pipeline-attestation\\:v1 {"producer":"infinitary"} -->',
  neutralizePipelineAttestation(
    `${NO_MISTAKES_ATTESTATION_PREFIX}{"head_sha":"${"a".repeat(40)}","producer":"infinitary"} -->`,
  ),
  "   trailing spaces   ",
];

function prose(next: () => number): string {
  const count = Math.floor(next() * 6);
  if (count === 0) return "";
  const eol = pick(next, EOLS);
  const parts: string[] = [];
  for (let i = 0; i < count; i++) parts.push(pick(next, FRAGMENTS));
  const joined = parts.join(eol);
  const tail = pick(next, ["", eol, `${eol}${eol}`]);
  return `${joined}${tail}`;
}

function makeValidation(next: () => number): LiveValidationSummary {
  const verdict = pick(next, VERDICTS);
  const total = verdict === "no-surface" ? 0 : Math.floor(next() * 12);
  const live = total === 0 ? 0 : Math.floor(next() * (total + 1));
  return {
    label: verdict === "no-surface" ? "No live surface" : "Passed live",
    reason: "Generated fixture.",
    revision: 1 + Math.floor(next() * 5),
    verdict,
    live,
    total,
    rows: [],
  };
}

describe("property: replacePipelineAttestation preserves outside bytes and enforces Careful record invariants", () => {
  it(`preserves bytes outside the review record, passes both readers and is idempotent across ${CASES} generated descriptions`, () => {
    const next = random(SEED);
    for (let i = 0; i < CASES; i++) {
      const mode = i % 4;
      const before = prose(next);
      const after = prose(next);
      const oldHead = sha(next);
      let newHead = sha(next);
      if (newHead === oldHead)
        newHead = `${oldHead.slice(0, 39)}${oldHead.endsWith("0") ? "1" : "0"}`;
      const validation = makeValidation(next);
      const expectedLive = {
        verdict: validation.verdict ?? "go",
        live: validation.live ?? 0,
        total: validation.total ?? 0,
      };
      const oldRecord = `${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify({
        head_sha: oldHead,
        steps:
          next() > 0.2
            ? ["review", "test", "document"].map((step) => ({ step, status: "completed" }))
            : [],
        producer: "infinitary",
        ...(next() > 0.2 ? { live_validation: { verdict: "go", live: 1, total: 2 } } : {}),
      })} -->`;
      const sig = `<!-- ${NO_MISTAKES_SIGNATURE} -->`;
      const eol = pick(next, EOLS);

      let body: string;
      let expectedPrefix: string;
      let expectedSuffix: string;
      if (mode === 0) {
        // Existing signature + existing Infinitary attestation.
        const sigBefore = next() > 0.3;
        expectedPrefix = sigBefore ? `${before}${sig}${eol}${eol}` : before;
        expectedSuffix = sigBefore ? after : `${eol}${eol}${sig}${after}`;
        body = `${expectedPrefix}${oldRecord}${expectedSuffix}`;
      } else if (mode === 1) {
        // Existing Infinitary attestation without signature outside.
        expectedPrefix = before;
        expectedSuffix = after;
        body = `${before}${oldRecord}${after}`;
      } else if (mode === 2) {
        // Existing signature, no attestation yet.
        body = `${before}${sig}${after}`;
        expectedPrefix = body;
        expectedSuffix = "";
      } else {
        // Neither signature nor attestation yet.
        body = before;
        expectedPrefix = body;
        expectedSuffix = "";
      }

      const updated = replacePipelineAttestation(body, newHead, validation);

      expect(updated.startsWith(expectedPrefix)).toBe(true);
      expect(updated.endsWith(expectedSuffix)).toBe(true);
      expect(readPipelineAttestation(updated)).toEqual({
        head: newHead,
        liveValidation: expectedLive,
      });
      expect(readRecord(updated, newHead)).toEqual({
        ok: true,
        live: expectedLive,
      });
      expect(readRecord(updated, oldHead).ok).toBe(false);
      expect(replacePipelineAttestation(updated, newHead, validation)).toBe(updated);
    }
  });

  it(`refuses unclosed, duplicate, unreadable and non-Infinitary review records across ${CASES} generated descriptions`, () => {
    const next = random(SEED ^ 0x55aa55);
    for (let i = 0; i < CASES; i++) {
      const defect = i % 4;
      const before = prose(next);
      const after = prose(next);
      const oldHead = sha(next);
      const newHead = sha(next);
      const validation = makeValidation(next);
      const good = `${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify({
        head_sha: oldHead,
        producer: "infinitary",
      })} -->`;

      let badBody: string;
      if (defect === 0) {
        // Unclosed comment (strip any stray ` -->` from after so it remains genuinely unclosed).
        badBody = `${before}${NO_MISTAKES_ATTESTATION_PREFIX}{"head_sha":"${oldHead}","producer":"infinitary"}${after.replaceAll(" -->", "")}`;
      } else if (defect === 1) {
        // Duplicate attestation comments.
        badBody = `${before}${good}${prose(next)}${good}${after}`;
      } else if (defect === 2) {
        // Unparseable JSON inside attestation comment.
        badBody = `${before}${NO_MISTAKES_ATTESTATION_PREFIX}{broken:${oldHead} -->${after}`;
      } else {
        // Non-Infinitary producer.
        const producer = pick(next, ["no-mistakes", "other-tool", "", undefined]);
        const payload =
          producer === undefined ? { head_sha: oldHead } : { head_sha: oldHead, producer };
        badBody = `${before}${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify(payload)} -->${after}`;
      }

      expect(() => replacePipelineAttestation(badBody, newHead, validation)).toThrow();
    }
  });
});
