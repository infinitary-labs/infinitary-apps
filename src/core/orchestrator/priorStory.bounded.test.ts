import { createHash } from "node:crypto";
import type {
  ChangePresentation,
  ChangePresentationRecord,
  PresentationPublication,
} from "@shared/changePresentation";
import type { HostedPresentationDestination } from "@shared/presentationDestination";
import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it } from "vitest";
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import {
  NO_MISTAKES_ATTESTATION_PREFIX,
  neutralizePipelineAttestation,
  pipelineAttestationSection,
  presentationAround,
  presentationContentHash,
  presentationRegionMarkers,
  replacePresentationRegion,
} from "../forge";
import { type PriorStoryTask, priorPublishedStory } from "./priorStory";

const TARGET_BRANCH = "inf/existing-pr-branch";
const OTHER_BRANCH = "inf/other-branch";
const TARGET_PR = 1463;
const OTHER_PR = 999;
const OLD_HEAD = "1".repeat(40);
const NEW_HEAD = "2".repeat(40);

const SAME_PUBLIC: HostedPresentationDestination = {
  host: "github.com",
  projectId: 101,
  fullName: "org/repo",
  visibility: "public",
};
const SAME_PRIVATE: HostedPresentationDestination = {
  host: "github.com",
  projectId: 101,
  fullName: "org/repo",
  visibility: "private",
};
const OTHER_PROJECT: HostedPresentationDestination = {
  host: "github.com",
  projectId: 202,
  fullName: "other/repo",
  visibility: "public",
};

const RISK = Object.fromEntries(
  RISK_DIMENSIONS.map((dimension) => [dimension, { level: "low", why: "Bounded check." }]),
) as RiskDeclaration;

function makeRevision(
  taskId: string,
  destination: HostedPresentationDestination,
  version: 1 | 2 = 2,
  title = "fix: prior title",
): ChangePresentation {
  return {
    version,
    taskId,
    revision: 1,
    destination,
    title,
    base: OLD_HEAD,
    head: OLD_HEAD,
    why: ["Original reason."],
    whatChanged: ["Original change."],
    before: ["Before."],
    after: ["After."],
    noPicture: "No screen changed.",
    views: [],
    assets: [],
    pictures: [],
    ...(version === 2 ? { checked: [{ check: "Tests", result: "Passed." }] } : {}),
    verification: ["Ran tests."],
    risk: RISK,
    requiredActions: [],
    unfinished: [],
    projectText: "",
  };
}

function makePublication(
  region: string,
  number: number,
  state: PresentationPublication["state"] = "confirmed",
  title?: string,
): PresentationPublication {
  return {
    revision: 1,
    head: OLD_HEAD,
    state,
    region,
    regionHash: createHash("sha256").update(region).digest("hex"),
    contentHash: presentationContentHash(makeRevision("t", SAME_PUBLIC)),
    number,
    ...(title !== undefined ? { title } : {}),
  };
}

type LedgerKind =
  | "none"
  | "prepared-only"
  | "publication-only"
  | "published-target"
  | "published-other-pr"
  | "reconciled-target"
  | "fork-published-target";

type TaskCase = {
  status: "open" | "active" | "done" | "dropped";
  dest: "same-public" | "same-private" | "other-project";
  branch: "target" | "other";
  ledgerKind: LedgerKind;
};

function buildTask(
  id: string,
  c: TaskCase,
  closedAt: number | null,
  updatedAt: number,
): PriorStoryTask {
  const destination =
    c.dest === "same-public"
      ? SAME_PUBLIC
      : c.dest === "same-private"
        ? SAME_PRIVATE
        : OTHER_PROJECT;
  const branch = c.branch === "target" ? TARGET_BRANCH : OTHER_BRANCH;
  const region = `## Why\n\nStory from ${id}.`;
  let presentation: ChangePresentationRecord | undefined;
  if (c.ledgerKind !== "none") {
    const rev = makeRevision(id, destination);
    const base: ChangePresentationRecord = {
      branch,
      revisions: [rev],
      receipts: [],
    };
    if (c.ledgerKind === "prepared-only") {
      presentation = base;
    } else if (c.ledgerKind === "publication-only") {
      presentation = { ...base, publication: makePublication(region, TARGET_PR, "uncertain") };
    } else if (c.ledgerKind === "published-target") {
      const pub = makePublication(region, TARGET_PR, "confirmed", "fix: prior title");
      presentation = { ...base, publication: pub, published: pub };
    } else if (c.ledgerKind === "published-other-pr") {
      const pub = makePublication(region, OTHER_PR, "confirmed", "fix: other pr");
      presentation = { ...base, publication: pub, published: pub };
    } else if (c.ledgerKind === "reconciled-target") {
      presentation = {
        ...base,
        reconciled: { number: TARGET_PR, region, story: true },
      };
    } else if (c.ledgerKind === "fork-published-target") {
      const pub = makePublication(region, TARGET_PR, "confirmed");
      presentation = { ...base, forkNumber: TARGET_PR, publication: pub, published: pub };
    }
  }
  return {
    id,
    key: `PRJ-${id}`,
    status: c.status,
    branch,
    updatedAt,
    closedAt,
    delivery: presentation ? { mode: "direct-pr", presentation } : null,
  };
}

function isSameProject(c: TaskCase): boolean {
  return c.dest === "same-public" || c.dest === "same-private";
}

function isLiveOwner(c: TaskCase): boolean {
  return (
    (c.status === "open" || c.status === "active") &&
    c.branch === "target" &&
    isSameProject(c) &&
    (c.ledgerKind === "publication-only" ||
      c.ledgerKind === "published-target" ||
      c.ledgerKind === "reconciled-target")
  );
}

function isClosedPublisher(c: TaskCase): boolean {
  return (
    (c.status === "done" || c.status === "dropped") &&
    c.branch === "target" &&
    isSameProject(c) &&
    (c.ledgerKind === "published-target" || c.ledgerKind === "reconciled-target")
  );
}

describe("priorPublishedStory bounded ownership rule", () => {
  const statuses: TaskCase["status"][] = ["open", "active", "done", "dropped"];
  const dests: TaskCase["dest"][] = ["same-public", "same-private", "other-project"];
  const branches: TaskCase["branch"][] = ["target", "other"];
  const ledgerKinds: LedgerKind[] = [
    "none",
    "prepared-only",
    "publication-only",
    "published-target",
    "published-other-pr",
    "reconciled-target",
    "fork-published-target",
  ];

  // Bounded check (goal + docs/forge.md): across every single-task state (168 cases) and
  // every representative pair in both input orders (2,592 pairs), an open pull request may
  // adopt a prior saved story if and only if at least one closed task on the same hosted
  // project previously published or reconciled a non-fork story onto that branch and PR number
  // and no other open or active task owns a story ledger for it.
  it("enforces the exact ownership rule across every single-task configuration (168 cases)", () => {
    let checked = 0;
    for (const status of statuses) {
      for (const dest of dests) {
        for (const branch of branches) {
          for (const ledgerKind of ledgerKinds) {
            const c: TaskCase = { status, dest, branch, ledgerKind };
            const task = buildTask(
              "prior-1",
              c,
              status === "done" || status === "dropped" ? 100 : null,
              100,
            );
            const result = priorPublishedStory({
              currentTaskId: "current-task",
              branch: TARGET_BRANCH,
              number: TARGET_PR,
              destination: SAME_PUBLIC,
              tasks: [task],
            });
            checked += 1;
            if (isLiveOwner(c)) {
              expect(result).toEqual({ kind: "active", owner: "PRJ-prior-1" });
            } else if (isClosedPublisher(c)) {
              expect(result.kind).toBe("prior");
              if (result.kind === "prior") {
                expect(result.prior.taskId).toBe("prior-1");
                expect(result.prior.number).toBe(TARGET_PR);
              }
            } else {
              expect(result).toEqual({ kind: "none" });
            }
          }
        }
      }
    }
    expect(checked).toBe(168);
  });

  it("is order-independent and picks the newest qualifying closed task across pairs (2,592 cases)", () => {
    const pairCases: TaskCase[] = [];
    for (const status of ["active", "done", "dropped"] as const) {
      for (const dest of ["same-public", "other-project"] as const) {
        for (const ledgerKind of [
          "prepared-only",
          "publication-only",
          "published-target",
          "published-other-pr",
          "reconciled-target",
          "fork-published-target",
        ] as const) {
          pairCases.push({ status, dest, branch: "target", ledgerKind });
        }
      }
    }
    expect(pairCases).toHaveLength(36);

    let checked = 0;
    for (const first of pairCases) {
      for (const second of pairCases) {
        const older = buildTask(
          "older",
          first,
          first.status === "done" || first.status === "dropped" ? 100 : null,
          100,
        );
        const newer = buildTask(
          "newer",
          second,
          second.status === "done" || second.status === "dropped" ? 200 : null,
          200,
        );
        const forward = priorPublishedStory({
          currentTaskId: "current-task",
          branch: TARGET_BRANCH,
          number: TARGET_PR,
          destination: SAME_PUBLIC,
          tasks: [older, newer],
        });
        const reversed = priorPublishedStory({
          currentTaskId: "current-task",
          branch: TARGET_BRANCH,
          number: TARGET_PR,
          destination: SAME_PUBLIC,
          tasks: [newer, older],
        });
        expect(forward).toEqual(reversed);
        checked += 2;

        if (isLiveOwner(first) || isLiveOwner(second)) {
          expect(forward.kind).toBe("active");
          if (forward.kind === "active") {
            expect(forward.owner).toBe(isLiveOwner(second) ? "PRJ-newer" : "PRJ-older");
          }
        } else if (isClosedPublisher(second)) {
          expect(forward.kind).toBe("prior");
          if (forward.kind === "prior") expect(forward.prior.taskId).toBe("newer");
        } else if (isClosedPublisher(first)) {
          expect(forward.kind).toBe("prior");
          if (forward.kind === "prior") expect(forward.prior.taskId).toBe("older");
        } else {
          expect(forward).toEqual({ kind: "none" });
        }
      }
    }
    expect(checked).toBe(2592);
  });
});

describe("follow-up region replacement bounded preservation rule", () => {
  // Bounded check (goal + docs/forge.md): across all combinations of surrounding text above/below,
  // legacy-marker vs markerless prior regions, and unchanged vs edited host bodies (36 cases),
  // replacing the prior closed task's story region preserves surrounding words, leaves no live
  // earlier attestation outside the new region, and refuses without rewriting whenever the prior
  // region was edited until exact recovery.replaceRegion is supplied.
  it("preserves surrounding text, neutralizes stray attestations, and guards human edits (36 cases)", () => {
    const oldTaskId = "closed01";
    const newTaskId = "follow02";
    const oldAttest = pipelineAttestationSection(OLD_HEAD, {
      label: "Demonstrated",
      reason: "Passed live.",
      revision: 1,
      verdict: "go",
      live: 1,
      total: 1,
      rows: [],
    });
    const newAttest = pipelineAttestationSection(NEW_HEAD, {
      label: "Demonstrated",
      reason: "Passed live.",
      revision: 1,
      verdict: "go",
      live: 2,
      total: 2,
      rows: [],
    });
    const newRegion = `## Why\n\nUpdated explanation.\n\n## What changed\n\n- Updated bullet.\n\n${newAttest}`;

    const aboves = ["", "Closes #1463\n\nData script: none", `Maintainer note\n\n${oldAttest}`];
    const belows = ["", "Human footnote below.", `Stray footer\n\n${oldAttest}`];
    const { start, end } = presentationRegionMarkers(oldTaskId);
    const priorRegions = [
      `## Why\n\nLine one.\nLine two.\nLine three.\nLine four.\n\n${oldAttest}`,
      `${start}\n\n## Why\n\nLine one.\nLine two.\nLine three.\nLine four.\n\n${oldAttest}\n\n${end}`,
    ];
    const mutations = ["unchanged", "edited-inside"] as const;

    let checked = 0;
    for (const above of aboves) {
      for (const below of belows) {
        for (const priorRegion of priorRegions) {
          for (const mutation of mutations) {
            const hostRegion =
              mutation === "unchanged"
                ? priorRegion
                : priorRegion.replace("Line two.", "Line two edited by human.");
            const hostBody = [above, hostRegion, below].filter(Boolean).join("\n\n");
            checked += 1;

            if (mutation === "unchanged") {
              const replaced = replacePresentationRegion(
                hostBody,
                priorRegion,
                newRegion,
                oldTaskId,
                [priorRegion],
              );
              const outside = presentationAround(replaced, newTaskId, [newRegion]);
              expect(outside).toBeDefined();
              if (!outside) throw new Error("Expected surrounding bounds around newRegion.");
              const finalBody = `${neutralizePipelineAttestation(outside.above)}${newRegion}${neutralizePipelineAttestation(outside.below)}`;
              expect(finalBody).toContain(newAttest);
              expect(finalBody).not.toContain(
                `${NO_MISTAKES_ATTESTATION_PREFIX}{"head_sha":"${OLD_HEAD}"`,
              );
              expect(readRecord(finalBody, NEW_HEAD)).toEqual({
                ok: true,
                live: { verdict: "go", live: 2, total: 2 },
              });
              // Every non-attestation surrounding word stays intact.
              if (above && !above.includes("no-mistakes")) {
                expect(finalBody.startsWith(`${above}\n\n`)).toBe(true);
              }
              if (below && !below.includes("no-mistakes")) {
                expect(finalBody.endsWith(`\n\n${below}`)).toBe(true);
              }
              // Only the new region remains; old task's hidden markers never survive.
              expect(finalBody).not.toContain(start);
              expect(finalBody).not.toContain(end);
            } else {
              expect(() =>
                replacePresentationRegion(hostBody, priorRegion, newRegion, oldTaskId, [
                  priorRegion,
                ]),
              ).toThrow(/Someone edited the generated story/);
              // Supplying the exact observed region recovers cleanly while preserving surroundings.
              const recovered = replacePresentationRegion(
                hostBody,
                hostRegion,
                newRegion,
                oldTaskId,
                [priorRegion],
              );
              expect(recovered).toContain(newRegion);
              expect(recovered).not.toContain("Line two edited by human.");
              if (above) expect(recovered.startsWith(`${above}\n\n`)).toBe(true);
              if (below) expect(recovered.endsWith(`\n\n${below}`)).toBe(true);
            }
          }
        }
      }
    }
    expect(checked).toBe(36);
  });
});
