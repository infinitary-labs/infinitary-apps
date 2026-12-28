import { validationVerdictSchema } from "@shared/liveValidation";
import type { LiveValidationSummary } from "@shared/liveValidationSummary";
import type { AuthorCarefulRecord } from "@shared/mergeReview";

/**
 * no-mistakes' signature line and v1 pipeline attestation on a Careful task's
 * github.com pull request (INF-1793, the captain's plan: "it's my intended design
 * to have infinitary's careful rigor be counted as no-mistakes in those PR
 * enforcements"). The markers are no-mistakes' own, byte for byte, from its
 * `internal/pipeline/steps/prsummary.go`; its `require-no-mistakes` check reads
 * only `head_sha` and each step's `step` and `status`, so `producer` is ignored there.
 */
export const NO_MISTAKES_SIGNATURE =
  "Updates from [git push no-mistakes](https://github.com/kunchenguid/no-mistakes)";
export const NO_MISTAKES_ATTESTATION_PREFIX = "<!-- no-mistakes-pipeline-attestation:v1 ";
const ATTESTATION_CLOSING = " -->";
/** no-mistakes' own escape: readable, but no longer the prefix its check scans for first. */
const ESCAPED_PREFIX = "<!-- no-mistakes-pipeline-attestation\\:v1 ";

function pipelineAttestationComment(head: string, validation?: LiveValidationSummary): string {
  const attestation = {
    head_sha: head,
    steps: ["review", "test", "document"].map((step) => ({ step, status: "completed" })),
    producer: "infinitary",
    ...(validation?.verdict
      ? {
          live_validation: {
            verdict: validation.verdict,
            live: validation.live ?? 0,
            total: validation.total ?? 0,
          },
        }
      : {}),
  };
  return `${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify(attestation)}${ATTESTATION_CLOSING}`;
}

/**
 * The three steps the check requires, each completed from the review and live-proof records at `head`, whatever the care's name (INF-1876).
 * Every line is an HTML comment, so a pull request shows none of it (INF-9545, the captain: "just the hidden
 * attestation ... is sufficient"). The checks find the signature's text anywhere in the description, so a
 * comment still passes them; it stays outside the attestation comment, whose body they parse as JSON.
 */
export function pipelineAttestationSection(
  head: string,
  validation?: LiveValidationSummary,
): string {
  return [`<!-- ${NO_MISTAKES_SIGNATURE} -->`, pipelineAttestationComment(head, validation)].join(
    "\n\n",
  );
}

/** Make another writer's attestation inert, so the check reads only the app's own. */
export function neutralizePipelineAttestation(text: string): string {
  return text.replaceAll(NO_MISTAKES_ATTESTATION_PREFIX, ESCAPED_PREFIX);
}

const REQUIRED_STEPS = ["review", "test", "document"] as const;
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * The Infinitary Careful record in someone else's pull request description,
 * read the way the project check `scripts/careful-review-check.mjs` reads it:
 * the signature, then the first record, which must parse, name `producer`
 * infinitary, a 40-character head and its live validation's verdict and
 * counts, and mark review, test and document completed, a later entry for a
 * step replacing an earlier one. Only those typed fields are kept, and the
 * verdict only when it is one Infinitary writes, since it is the author's text.
 * Undefined for any other description, another tool's record included.
 */
export function readPipelineAttestation(description: string): AuthorCarefulRecord | undefined {
  if (!description.includes(NO_MISTAKES_SIGNATURE)) return undefined;
  const start = description.indexOf(NO_MISTAKES_ATTESTATION_PREFIX);
  if (start < 0) return undefined;
  const from = start + NO_MISTAKES_ATTESTATION_PREFIX.length;
  const end = description.indexOf(ATTESTATION_CLOSING, from);
  if (end < 0) return undefined;
  let record: unknown;
  try {
    record = JSON.parse(description.slice(from, end));
  } catch {
    return undefined;
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return undefined;
  const {
    head_sha: head,
    steps,
    producer,
    live_validation: live,
  } = record as Record<string, unknown>;
  if (producer !== "infinitary" || typeof head !== "string" || !FULL_COMMIT.test(head))
    return undefined;
  if (!Array.isArray(steps) || !live || typeof live !== "object") return undefined;
  const statuses = new Map<string, unknown>();
  for (const item of steps) {
    if (!item || typeof item !== "object" || typeof item.step !== "string") return undefined;
    statuses.set(item.step, item.status);
  }
  if (REQUIRED_STEPS.some((step) => statuses.get(step) !== "completed")) return undefined;
  const { verdict, live: passed, total } = live as Record<string, unknown>;
  const kept = validationVerdictSchema.safeParse(verdict);
  if (!kept.success || !isCount(passed) || !isCount(total) || passed > total) return undefined;
  return { head, liveValidation: { verdict: kept.data, live: passed, total } };
}

/**
 * Replace or append Infinitary's Careful review record in a live pull request
 * description while preserving every byte outside the review record (including
 * line endings and manually attached native media). Refuses an unclosed,
 * repeated or non-Infinitary attestation comment rather than guessing or
 * overwriting surrounding text.
 */
export function replacePipelineAttestation(
  description: string,
  head: string,
  validation: LiveValidationSummary,
): string {
  if (!FULL_COMMIT.test(head))
    throw new Error("A Careful review record requires a full 40-character commit SHA.");
  const live = validation.live ?? 0;
  const total = validation.total ?? 0;
  if (
    !validationVerdictSchema.safeParse(validation.verdict).success ||
    !isCount(live) ||
    !isCount(total) ||
    live > total
  )
    throw new Error("A Careful review record requires accepted live validation results.");
  const comment = pipelineAttestationComment(head, validation);
  const section = pipelineAttestationSection(head, validation);
  const start = description.indexOf(NO_MISTAKES_ATTESTATION_PREFIX);
  if (start < 0) {
    const addition = description.includes(NO_MISTAKES_SIGNATURE) ? comment : section;
    if (description.length === 0) return addition;
    const eol = description.includes("\r\n") ? "\r\n" : "\n";
    const separator = description.endsWith(`${eol}${eol}`)
      ? ""
      : description.endsWith(eol)
        ? eol
        : `${eol}${eol}`;
    return `${description}${separator}${addition}`;
  }
  const from = start + NO_MISTAKES_ATTESTATION_PREFIX.length;
  const end = description.indexOf(ATTESTATION_CLOSING, from);
  if (end < 0)
    throw new Error(
      "The live pull request description holds an unclosed Careful review record comment; nothing was sent.",
    );
  if (description.indexOf(NO_MISTAKES_ATTESTATION_PREFIX, from) >= 0)
    throw new Error(
      "The live pull request description holds more than one Careful review record comment; nothing was sent.",
    );
  let existing: unknown;
  try {
    existing = JSON.parse(description.slice(from, end));
  } catch {
    throw new Error(
      "The live pull request description holds a review record comment that could not be parsed as Infinitary's; nothing was sent.",
    );
  }
  if (
    !existing ||
    typeof existing !== "object" ||
    Array.isArray(existing) ||
    (existing as Record<string, unknown>).producer !== "infinitary"
  )
    throw new Error(
      "The live pull request description holds a review record that was not written by Infinitary; nothing was sent.",
    );
  const before = description.slice(0, start);
  const after = description.slice(end + ATTESTATION_CLOSING.length);
  const hasSignatureOutside =
    before.includes(NO_MISTAKES_SIGNATURE) || after.includes(NO_MISTAKES_SIGNATURE);
  return `${before}${hasSignatureOutside ? comment : section}${after}`;
}
