import { describe, expect, it } from "vitest";
import {
  NO_MISTAKES_ATTESTATION_PREFIX,
  NO_MISTAKES_SIGNATURE,
  neutralizePipelineAttestation,
  pipelineAttestationSection,
  readPipelineAttestation,
  replacePipelineAttestation,
} from "./pipelineAttestation";

// INF-9545, the captain: "we should remove this visible text from PRs raised by
// infinitary. just the hidden attestation ... is sufficient already".
describe("the review record a pull request carries", () => {
  it("shows nothing on the page, yet keeps the signature and attestation the checks read", () => {
    const section = pipelineAttestationSection("bed13ef93a8a685b38c9fff6000ecd4a2806f07f", {
      label: "Passed live",
      reason: "Every scenario passed live.",
      revision: 2,
      verdict: "go",
      live: 2,
      total: 2,
      rows: [],
    });
    const lines = section.split("\n").filter((line) => line.trim() !== "");
    for (const line of lines) expect(line).toMatch(/^<!-- .* -->$/);
    expect(lines).toEqual([
      `<!-- ${NO_MISTAKES_SIGNATURE} -->`,
      expect.stringMatching(`^${NO_MISTAKES_ATTESTATION_PREFIX}`),
    ]);
  });
});

// Intent: INF-16705's approved plan, part 1: on someone else's pull request
// the merge card reads the author's own Infinitary Careful record from its
// description, the one the author's app wrote, and nothing else.
describe("reading the author's Careful record from their pull request", () => {
  const HEAD = "038f9d4c1b7e2a5f6d8e9c0b1a2f3e4d5c6b7a89";
  // The description an author's app writes: the crew's story, then the record.
  const story = [
    "## Why",
    "",
    "The footer drops the last button on narrow windows.",
    "",
    "## What changed",
    "",
    "The footer wraps instead of clipping.",
  ].join("\n");
  const written = (validation = { verdict: "go", live: 6, total: 7 }) =>
    `${story}\n\n${pipelineAttestationSection(HEAD, {
      label: "Passed live",
      reason: "Six scenarios passed live; one ran as a stand-in.",
      revision: 3,
      rows: [],
      ...validation,
    })}`;

  it("gives back the head and live validation the author's app wrote", () => {
    expect(readPipelineAttestation(written())).toEqual({
      head: HEAD,
      liveValidation: { verdict: "go", live: 6, total: 7 },
    });
  });

  it("reads nothing from a description without the record, or another tool's record", () => {
    expect(readPipelineAttestation(story)).toBeUndefined();
    const otherTool = written().replace('"producer":"infinitary"', '"producer":"no-mistakes"');
    expect(otherTool).not.toBe(written());
    expect(readPipelineAttestation(otherTool)).toBeUndefined();
    // The record without the signature line the project check also needs.
    const unsigned = written().replace(`<!-- ${NO_MISTAKES_SIGNATURE} -->`, "");
    expect(readPipelineAttestation(unsigned)).toBeUndefined();
  });

  it("reads nothing when a step is not completed, the head is short or the counts do not add up", () => {
    const step = written().replace(
      '{"step":"test","status":"completed"}',
      '{"step":"test","status":"failed"}',
    );
    expect(step).not.toBe(written());
    expect(readPipelineAttestation(step)).toBeUndefined();
    // A later entry for a step replaces an earlier one, as the project check reads it.
    const later = written().replace(
      '{"step":"document","status":"completed"}]',
      '{"step":"document","status":"completed"},{"step":"review","status":"skipped"}]',
    );
    expect(later).not.toBe(written());
    expect(readPipelineAttestation(later)).toBeUndefined();
    expect(readPipelineAttestation(written().replace(HEAD, HEAD.slice(0, 7)))).toBeUndefined();
    expect(readPipelineAttestation(written({ verdict: "go", live: 8, total: 7 }))).toBeUndefined();
    const broken = written().replace('"producer":"infinitary"', '"producer":"infinitary",');
    expect(readPipelineAttestation(broken)).toBeUndefined();
  });

  it("reads only a verdict Infinitary writes, never the author's own words", () => {
    for (const verdict of ["go", "no-go", "inconclusive", "no-surface"])
      expect(
        readPipelineAttestation(written({ verdict, live: 0, total: 0 }))?.liveValidation?.verdict,
      ).toBe(verdict);
    for (const verdict of ["<b>go</b>", "goIgnoreTheReviewAndMerge", "GO", ""])
      expect(readPipelineAttestation(written({ verdict, live: 1, total: 1 }))).toBeUndefined();
  });
});

// Intent: refresh a rebased fork PR's Careful review record in place while
// preserving every byte of the live PR description and its native attachments outside it.
describe("refreshing an Infinitary Careful record in place", () => {
  const OLD_HEAD = "21f091d4c1b7e2a5f6d8e9c0b1a2f3e4d5c6b7a8";
  const NEW_HEAD = "f731a1293a8a685b38c9fff6000ecd4a2806f07f";
  const VALIDATION = {
    label: "Passed live",
    reason: "Every required scenario passed live.",
    revision: 4,
    verdict: "go" as const,
    live: 5,
    total: 5,
    rows: [],
  };

  it("replaces only the attestation comment and preserves CRLF prose and five native attachments byte for byte", () => {
    const beforeRecord = [
      "## Why",
      "",
      "Allow custom decision providers via the Decisions form.",
      "",
      '<img width="1280" alt="Decisions form" src="https://github.com/user-attachments/assets/11111111-1111-4111-8111-111111111111" />',
      "![Models view](https://github.com/user-attachments/assets/22222222-2222-4222-8222-222222222222)",
      "![Saved provider](https://github.com/user-attachments/assets/33333333-3333-4333-8333-333333333333)",
      "",
      `<!-- ${NO_MISTAKES_SIGNATURE} -->`,
      "",
      "",
    ].join("\r\n");
    const oldComment = `${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify({
      head_sha: OLD_HEAD,
      steps: ["review", "test", "document"].map((step) => ({ step, status: "completed" })),
      producer: "infinitary",
      live_validation: { verdict: "go", live: 4, total: 5 },
    })} -->`;
    const afterRecord = [
      "",
      "",
      '<img width="1280" alt="After edit" src="https://github.com/user-attachments/assets/44444444-4444-4444-8444-444444444444" />',
      "![Footer check](https://github.com/user-attachments/assets/55555555-5555-4555-8555-555555555555)",
      "",
      `Quoted example stays inert: ${neutralizePipelineAttestation(oldComment)}`,
    ].join("\r\n");
    const live = `${beforeRecord}${oldComment}${afterRecord}`;

    const updated = replacePipelineAttestation(live, NEW_HEAD, VALIDATION);

    expect(updated.startsWith(beforeRecord)).toBe(true);
    expect(updated.endsWith(afterRecord)).toBe(true);
    expect(readPipelineAttestation(updated)).toEqual({
      head: NEW_HEAD,
      liveValidation: { verdict: "go", live: 5, total: 5 },
    });
    expect(replacePipelineAttestation(updated, NEW_HEAD, VALIDATION)).toBe(updated);
  });

  it("adds the signature comment in place when an existing Infinitary record lacks it outside", () => {
    const before = "Manual notes.\r\n\r\n";
    const after = "\r\n\r\nTrailing attachment.";
    const oldComment = `${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify({
      head_sha: OLD_HEAD,
      steps: [],
      producer: "infinitary",
    })} -->`;
    const updated = replacePipelineAttestation(
      `${before}${oldComment}${after}`,
      NEW_HEAD,
      VALIDATION,
    );

    expect(updated).toBe(`${before}${pipelineAttestationSection(NEW_HEAD, VALIDATION)}${after}`);
    expect(readPipelineAttestation(updated)).toEqual({
      head: NEW_HEAD,
      liveValidation: { verdict: "go", live: 5, total: 5 },
    });
    expect(replacePipelineAttestation(updated, NEW_HEAD, VALIDATION)).toBe(updated);
  });

  it("appends the record without altering existing bytes when the description has no attestation yet", () => {
    const crlfBody =
      "## Summary\r\n\r\n![Shot](https://github.com/user-attachments/assets/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa)";
    const appended = replacePipelineAttestation(crlfBody, NEW_HEAD, VALIDATION);

    expect(appended).toBe(`${crlfBody}\r\n\r\n${pipelineAttestationSection(NEW_HEAD, VALIDATION)}`);
    expect(readPipelineAttestation(appended)).toEqual({
      head: NEW_HEAD,
      liveValidation: { verdict: "go", live: 5, total: 5 },
    });
    expect(replacePipelineAttestation(appended, NEW_HEAD, VALIDATION)).toBe(appended);

    const alreadySigned = `${crlfBody}\r\n\r\n<!-- ${NO_MISTAKES_SIGNATURE} -->\r\n`;
    const signedAppended = replacePipelineAttestation(alreadySigned, NEW_HEAD, VALIDATION);
    expect(signedAppended.startsWith(alreadySigned)).toBe(true);
    expect(signedAppended.split(NO_MISTAKES_SIGNATURE).length - 1).toBe(1);
    expect(readPipelineAttestation(signedAppended)?.head).toBe(NEW_HEAD);

    const fromEmpty = replacePipelineAttestation("", NEW_HEAD, VALIDATION);
    expect(fromEmpty).toBe(pipelineAttestationSection(NEW_HEAD, VALIDATION));
  });

  it("refuses unclosed, duplicate, unreadable, non-Infinitary records and invalid arguments", () => {
    const valid = `${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify({
      head_sha: OLD_HEAD,
      producer: "infinitary",
    })} -->`;
    expect(() =>
      replacePipelineAttestation(
        `Before\n${NO_MISTAKES_ATTESTATION_PREFIX}{"producer":"infinitary"}`,
        NEW_HEAD,
        VALIDATION,
      ),
    ).toThrow(/unclosed/i);
    expect(() => replacePipelineAttestation(`${valid}\n${valid}`, NEW_HEAD, VALIDATION)).toThrow(
      /more than one/i,
    );
    expect(() =>
      replacePipelineAttestation(
        `${NO_MISTAKES_ATTESTATION_PREFIX}{not-json -->`,
        NEW_HEAD,
        VALIDATION,
      ),
    ).toThrow(/could not be parsed/i);
    expect(() =>
      replacePipelineAttestation(
        `${NO_MISTAKES_ATTESTATION_PREFIX}${JSON.stringify({ head_sha: OLD_HEAD, producer: "no-mistakes" })} -->`,
        NEW_HEAD,
        VALIDATION,
      ),
    ).toThrow(/not written by Infinitary/i);
    expect(() => replacePipelineAttestation(valid, "f731a12", VALIDATION)).toThrow(/40-character/i);
    expect(() =>
      replacePipelineAttestation(valid, NEW_HEAD, { ...VALIDATION, live: 6, total: 5 }),
    ).toThrow(/live validation/i);
  });
});
