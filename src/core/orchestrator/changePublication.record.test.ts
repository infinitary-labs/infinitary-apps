import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveValidation } from "@shared/liveValidation";
import { describe, expect, it, vi } from "vitest";
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import { stub } from "../../../tests/helpers/githubForgeStub";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { original, publishedStory, saved, storyFixture } from "../../../tests/helpers/savedStory";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import {
  NO_MISTAKES_ATTESTATION_PREFIX,
  NO_MISTAKES_SIGNATURE,
  pipelineAttestationSection,
  readPipelineAttestation,
} from "../forge";
import { GithubGatewayService } from "./githubGateway";
import { storyValidationOf } from "./reviewCarry";

// Integration cohort (docs/test-cohorts.md): real git at the run's own
// priority, the slowest test (the first, which loads the file's modules)
// 1.44 s at its fastest of five Mac runs, so five times fits vitest's 5 s
// default and the file sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The review record at the end of a published story (docs/forge.md, "No-mistakes' attestation").
describe("the review record at the end of a published story", () => {
  // INF-1793, the captain: "it's my intended design to have infinitary's careful rigor be counted
  // as no-mistakes in those PR enforcements". Since INF-1876 the records decide, not the care's
  // name: a passed review and accepted live proof at the version write the lines at any care.
  // INF-7476, the captain's answer A: "Only where the project's checks read it, with no new
  // setting"; a crewmate asks for it where a failed check kept outside those files reads it.
  it.each([
    ["reviewed", true, undefined, true],
    ["standard", true, undefined, true],
    ["reviewed", false, undefined, false],
    ["reviewed", false, true, true],
  ] as const)(
    "INF-1793: a %s story, checks naming the record %s and a crewmate's ask %s, carries no-mistakes' attestation: %s",
    async (rigor, checksRead, record, carried) => {
      const at = await saved();
      at.tasks.placement.setDevice("ab12cd34", null);
      at.repos.configure(at.tasks.get("ab12cd34")!.repoId!, { rigor });
      at.forge.checksReadRecord = async () => checksRead;
      seedDelivery(at.tasks, "ab12cd34", {
        reviewVerdict: "pass",
        reviewSha: original,
        liveValidation: noSurfaceProof(original),
      });
      const title = "fix: explain the publication recovery";
      at.tasks.delivery.updateChangePresentation("ab12cd34", (current) => ({
        ...current!,
        revisions: [...current!.revisions, { ...at.story, revision: 2, title }],
      }));
      const ask = record ? { record } : {};
      await at.service.publication.open("ab12cd34", { title, presentation: 2, ...ask });
      const body = at.forge.change?.body ?? "";
      expect(at.tasks.delivery.changePresentation("ab12cd34")?.published?.revision).toBe(2);
      expect(body).not.toContain("infinitary-story");
      expect(body.includes(NO_MISTAKES_SIGNATURE)).toBe(carried);
      const start =
        body.indexOf(NO_MISTAKES_ATTESTATION_PREFIX) + NO_MISTAKES_ATTESTATION_PREFIX.length;
      expect(start >= NO_MISTAKES_ATTESTATION_PREFIX.length).toBe(carried);
      if (!carried) return;
      expect(JSON.parse(body.slice(start, body.indexOf(" -->", start)))).toEqual({
        head_sha: original,
        steps: [
          { step: "review", status: "completed" },
          { step: "test", status: "completed" },
          { step: "document", status: "completed" },
        ],
        producer: "infinitary",
      });
    },
  );
});

// Intent: refresh a rebased fork PR's Careful review record in place over real
// GitHub HTTP requests and real git repositories without touching surrounding prose,
// CRLF endings, PR title, or manually attached native screenshots.
describe("refreshing a rebased fork pull request's Careful review record in place", () => {
  function git(dir: string, args: string[]): string {
    return execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Contributor",
        GIT_AUTHOR_EMAIL: "contributor@example.invalid",
        GIT_COMMITTER_NAME: "Contributor",
        GIT_COMMITTER_EMAIL: "contributor@example.invalid",
      },
    }).trim();
  }

  function carriedProof(runHead: string, acceptedAtHead: string): LiveValidation {
    const scenario = {
      id: "decisions-form",
      source: "fork contribution Decisions form",
      importance: "required" as const,
      action: "Add a custom decision provider through the Decisions form.",
      expected: "Provider saves to models.json and appears in the list.",
      adverse: "Invalid URL is rejected.",
      environment: "Real app.",
      signal: "Row shown and models.json written.",
      boundary: "Renderer and core config store.",
    };
    return {
      scenarioRevision: 1,
      scenarios: [scenario],
      plans: [
        {
          revision: 1,
          reason: "Validate Decisions form custom provider flow.",
          scenarios: [scenario],
          at: 1,
        },
      ],
      runs: [
        {
          kind: "run",
          id: "run-1",
          revision: 1,
          head: runHead,
          scenarioRevision: 1,
          deviceId: null,
          at: 2,
          completion: "complete",
          verdict: "go",
          reason: "Passed live in the app.",
          evidence: [],
          observations: [
            {
              scenario: "decisions-form",
              result: "pass",
              live: true,
              actual: "Saved and displayed custom provider.",
              unproven: [],
              standIns: [],
              evidence: [],
            },
          ],
        },
      ],
      permissions: [],
      reviews: [
        {
          kind: "review",
          head: acceptedAtHead,
          revision: 1,
          code: "clear",
          coverage: "complete",
          coverageReason: "Rebase did not reach the validated form or config boundary.",
          effects: [],
          omitted: [],
          verdict: "go",
          reason: "Independent review cleared the rebased commit and accepted the prior live run.",
          reviewer: "reviewer-rebased",
          scenarioRevision: 1,
          at: 3,
        },
      ],
    };
  }

  async function forkWorld(options: { checksReadRecord?: boolean } = {}) {
    const root = scratchDir("fork-record-refresh");
    const upstreamBare = join(root, "upstream.git");
    const forkBare = join(root, "fork.git");
    const work = join(root, "work");
    git(root, ["init", "--bare", "-b", "main", upstreamBare]);
    git(root, ["init", "--bare", "-b", "main", forkBare]);
    git(root, ["clone", upstreamBare, work]);
    writeFileSync(join(work, "README.md"), "base\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "chore: initial"]);
    git(work, ["push", "origin", "main"]);
    git(work, ["remote", "add", "fork", forkBare]);
    git(work, ["push", "fork", "main"]);

    const branch = "inf/custom-decision-providers";
    git(work, ["checkout", "-b", branch]);
    writeFileSync(join(work, "feature.txt"), "v1\n");
    git(work, ["add", "feature.txt"]);
    git(work, ["commit", "-m", "feat: add custom decision providers"]);
    const head1 = git(work, ["rev-parse", "HEAD"]);
    git(work, ["push", "fork", branch]);

    const prNumber = 3117;
    const prTitle = "feat: add custom decision providers";
    let prHead = head1;
    let prBody = "";
    const patches: { path: string; body: Record<string, unknown> }[] = [];
    let onNextPatch: (() => void) | undefined;
    let onNextReadBack: (() => void) | undefined;
    let patchCount = 0;

    const pullJson = () => ({
      number: prNumber,
      title: prTitle,
      body: prBody,
      state: "open",
      draft: false,
      html_url: `https://github.com/upstream/infinitary-apps/pull/${prNumber}`,
      head: {
        ref: branch,
        sha: prHead,
        repo: { full_name: "contributor/infinitary-apps" },
      },
      base: { ref: "main" },
    });

    const { forge } = await stub(
      {
        "GET /repos/upstream/infinitary-apps": () => ({
          json: {
            id: 9001,
            full_name: "upstream/infinitary-apps",
            default_branch: "main",
            visibility: "public",
            private: false,
            permissions: { push: false },
          },
        }),
        "GET /repos/upstream/infinitary-apps/pulls": () => {
          if (patchCount > 0 && onNextReadBack) {
            const hook = onNextReadBack;
            onNextReadBack = undefined;
            hook();
          }
          return { json: [pullJson()] };
        },
        [`GET /repos/upstream/infinitary-apps/pulls/${prNumber}`]: () => {
          if (onNextPatch) {
            const hook = onNextPatch;
            onNextPatch = undefined;
            hook();
          }
          return { json: pullJson() };
        },
        [`PATCH /repos/upstream/infinitary-apps/pulls/${prNumber}`]: (seen) => {
          const body = (seen.body ?? {}) as Record<string, unknown>;
          patches.push({ path: seen.url.split("?")[0] ?? "", body });
          patchCount++;
          if (typeof body.body === "string") prBody = body.body;
          return { json: pullJson() };
        },
        [`GET /repos/contributor/infinitary-apps/git/ref/heads/${encodeURIComponent(branch)}`]:
          () => ({
            json: {
              object: { type: "commit", sha: git(forkBare, ["rev-parse", `refs/heads/${branch}`]) },
            },
          }),
        "GET /repos/upstream/infinitary-apps/branches/main": () => ({
          json: { commit: { sha: git(upstreamBare, ["rev-parse", "refs/heads/main"]) } },
        }),
        "GET /repos/upstream/infinitary-apps/git/ref/heads/main": () => ({
          json: {
            object: { type: "commit", sha: git(upstreamBare, ["rev-parse", "refs/heads/main"]) },
          },
        }),
        "GET /repos/upstream/infinitary-apps/contents/.github/workflows": () => ({
          json:
            options.checksReadRecord === false
              ? []
              : [
                  {
                    type: "file",
                    name: "careful-review-check.yml",
                    path: ".github/workflows/careful-review-check.yml",
                  },
                ],
        }),
        "GET /repos/upstream/infinitary-apps/contents/.github/workflows/careful-review-check.yml":
          () => ({
            json: {
              encoding: "base64",
              content: Buffer.from("# checks no-mistakes-pipeline-attestation\n").toString(
                "base64",
              ),
            },
          }),
        "GET /repos/upstream/infinitary-apps/rules/branches/main": () => ({ json: [] }),
      },
      undefined,
      {
        owner: "upstream",
        name: "infinitary-apps",
        source: { id: 210, fullName: "contributor/infinitary-apps" },
      },
    );

    const at = setup({ forge });
    at.readHead.mockImplementation(async () => git(work, ["rev-parse", "HEAD"]));
    await insertDirectPrTask(at.tasks, at.repos, {
      branch,
      repoDir: work,
      worktreeDir: work,
    });
    const repoId = at.tasks.get("ab12cd34")?.repoId;
    if (!repoId) throw new Error("Expected task repoId");
    at.repos.configure(repoId, { rigor: "reviewed" });
    seedDelivery(at.tasks, "ab12cd34", {
      prNumber,
      prUrl: `https://github.com/upstream/infinitary-apps/pull/${prNumber}`,
      contribution: {
        kind: "fork",
        upstream: { fullName: "upstream/infinitary-apps", defaultBranch: "main" },
        fork: {
          id: 210,
          fullName: "contributor/infinitary-apps",
          cloneUrl: forkBare,
        },
      },
      reviewVerdict: "pass",
      reviewSha: head1,
      liveValidation: carriedProof(head1, head1),
    });

    const destination = await forge.storyDestination();
    const story = {
      ...storyFixture(),
      title: prTitle,
      base: head1,
      head: head1,
      destination,
    };
    const basePublished = publishedStory(story, prNumber);
    const region =
      options.checksReadRecord === false
        ? basePublished.region
        : `${basePublished.region}\n\n${pipelineAttestationSection(head1, {
            label: "Passed live",
            reason: "Passed live in the app.",
            revision: 1,
            verdict: "go",
            live: 1,
            total: 1,
            rows: [],
          })}`;
    const published = {
      ...basePublished,
      title: prTitle,
      region,
      regionHash: createHash("sha256").update(region).digest("hex"),
    };
    prBody = published.region;
    at.tasks.delivery.updateChangePresentation("ab12cd34", () => ({
      branch,
      revisions: [story],
      receipts: [],
      publication: published,
      published,
    }));

    const rebase = () => {
      // Advance upstream main, then rebase the contribution branch onto it and push to fork.
      const upstreamWork = join(root, "upstream-work");
      git(root, ["clone", upstreamBare, upstreamWork]);
      writeFileSync(join(upstreamWork, "UPSTREAM.md"), "new main commit\n");
      git(upstreamWork, ["add", "UPSTREAM.md"]);
      git(upstreamWork, ["commit", "-m", "chore: upstream main moves"]);
      git(upstreamWork, ["push", "origin", "main"]);
      git(work, ["fetch", "origin", "main"]);
      git(work, ["rebase", "origin/main"]);
      const head2 = git(work, ["rev-parse", "HEAD"]);
      git(work, ["push", "--force-with-lease", "fork", branch]);
      prHead = head2;
      return head2;
    };

    return {
      at,
      forge,
      branch,
      prNumber,
      prTitle,
      head1,
      patches,
      rebase,
      getBody: () => prBody,
      setBody: (next: string) => {
        prBody = next;
      },
      setOnNextPatch: (fn: () => void) => {
        onNextPatch = fn;
      },
      setOnNextReadBack: (fn: () => void) => {
        onNextReadBack = fn;
      },
    };
  }

  it("refreshes the Careful record in place after a reviewed fork rebase, preserving CRLF prose and five native screenshots byte for byte", async () => {
    const world = await forkWorld();
    const initialBody = world.getBody();
    const attIndex = initialBody.indexOf(NO_MISTAKES_ATTESTATION_PREFIX);
    const attEnd = initialBody.indexOf(" -->", attIndex) + " -->".length;
    // Simulate manual GitHub web-UI edits adding CRLF endings and five native screenshots.
    const prefix = [
      initialBody.slice(0, attIndex).replaceAll("\n", "\r\n"),
      '<img width="1280" alt="Shot 1" src="https://github.com/user-attachments/assets/11111111-1111-4111-8111-111111111111" />',
      "![Shot 2](https://github.com/user-attachments/assets/22222222-2222-4222-8222-222222222222)",
      "![Shot 3](https://github.com/user-attachments/assets/33333333-3333-4333-8333-333333333333)",
      "",
    ].join("\r\n");
    const suffix = [
      "",
      '<img width="1280" alt="Shot 4" src="https://github.com/user-attachments/assets/44444444-4444-4444-8444-444444444444" />',
      "![Shot 5](https://github.com/user-attachments/assets/55555555-5555-4555-8555-555555555555)",
    ].join("\r\n");
    const manualBody = `${prefix}${initialBody.slice(attIndex, attEnd)}${suffix}`;
    world.setBody(manualBody);

    const head2 = world.rebase();
    expect(head2).not.toBe(world.head1);

    // Before independent review covers head2, refresh is refused with zero PATCH writes.
    const unreviewed = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    expect(unreviewed).toContain("needs a passed independent review and accepted live validation");
    expect(world.patches).toHaveLength(0);
    expect(world.getBody()).toBe(manualBody);

    // Raw github_write description edits stay refused and point to record alone.
    const gateway = new GithubGatewayService({
      tasks: world.at.tasks,
      repos: world.at.repos,
      forgeFor: () => world.forge,
      readChecks: async () => "ok",
      now: () => 1_700_000_000_000,
    });
    const rawRefusal = await gateway.write("ab12cd34", {
      method: "PATCH",
      path: `/repos/upstream/infinitary-apps/pulls/${world.prNumber}`,
      body: JSON.stringify({ body: "Raw overwrite" }),
    });
    expect(rawRefusal).toContain("raw writes cannot replace its evidence region");
    expect(rawRefusal).toContain("pass record alone");
    expect(world.patches).toHaveLength(0);

    // Record independent review of head2 accepting the earlier live proof run from head1.
    seedDelivery(world.at.tasks, "ab12cd34", {
      reviewVerdict: "pass",
      reviewSha: head2,
      liveValidation: carriedProof(world.head1, head2),
    });

    const savedRegionBefore = world.at.tasks.delivery.changePresentation("ab12cd34", world.branch)
      ?.published?.region;

    const refreshed = await world.at.service.publication.open("ab12cd34", {
      title: "Different title must not be sent",
      record: true,
    });
    expect(refreshed).toContain("Refreshed the Careful review record in place");
    expect(world.patches).toHaveLength(1);
    // Description-only PATCH: no title field sent.
    expect(Object.keys(world.patches[0]?.body ?? {})).toEqual(["body"]);

    const liveAfter = world.getBody();
    expect(liveAfter.startsWith(prefix)).toBe(true);
    expect(liveAfter.endsWith(suffix)).toBe(true);
    expect(readPipelineAttestation(liveAfter)).toEqual({
      head: head2,
      liveValidation: { verdict: "go", live: 1, total: 1 },
    });
    expect(readRecord(liveAfter, head2)).toEqual({
      ok: true,
      live: { verdict: "go", live: 1, total: 1 },
    });
    expect(readRecord(liveAfter, world.head1)).toMatchObject({
      ok: false,
      problem: "another version",
    });
    // Manual edits on the live PR mean the saved story region stays untouched so later writes guard them.
    expect(
      world.at.tasks.delivery.changePresentation("ab12cd34", world.branch)?.published?.region,
    ).toBe(savedRegionBefore);

    // Repeating the same call is an idempotent no-op with zero additional PATCHes.
    await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    expect(world.patches).toHaveLength(1);
  });

  it("refuses concurrent edits, foreign/malformed records and mixed flags without losing the live description", async () => {
    const world = await forkWorld();
    const head2 = world.rebase();
    seedDelivery(world.at.tasks, "ab12cd34", {
      reviewVerdict: "pass",
      reviewSha: head2,
      liveValidation: carriedProof(world.head1, head2),
    });

    // Mixed around + record without presentation is refused.
    const mixed = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
      around: { from: "a", to: "b" },
    });
    expect(mixed).toContain("without presentation, body, around or recovery");
    expect(world.patches).toHaveLength(0);

    // Foreign producer record is refused with zero PATCH writes.
    const originalBody = world.getBody();
    const foreignBody = originalBody.replace('"producer":"infinitary"', '"producer":"no-mistakes"');
    world.setBody(foreignBody);
    const foreignResult = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    expect(foreignResult).toContain("not written by Infinitary");
    expect(world.patches).toHaveLength(0);
    expect(world.getBody()).toBe(foreignBody);

    // Pre-write simultaneous edit caught by GithubForge.updateChangeBody reread.
    world.setBody(originalBody);
    const editedConcurrently = `${originalBody}\r\n\r\nEdited by maintainer before PATCH.`;
    world.setOnNextPatch(() => {
      world.setBody(editedConcurrently);
    });
    const racedBefore = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    expect(racedBefore).toContain("changed after it was read");
    expect(world.patches).toHaveLength(0);
    expect(world.getBody()).toBe(editedConcurrently);

    // Post-write simultaneous edit caught on read-back.
    world.setBody(originalBody);
    world.setOnNextReadBack(() => {
      world.setBody(`${world.getBody()}\n\nEdited right after PATCH.`);
    });
    const racedAfter = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    expect(racedAfter).toContain("did not read back as sent");
    expect(world.patches).toHaveLength(1);
  });

  it("syncs an unmodified published story region and appends a missing record while setting pipelineRecord when workflows do not name it", async () => {
    const synced = await forkWorld({ checksReadRecord: true });
    const syncedHead = synced.rebase();
    seedDelivery(synced.at.tasks, "ab12cd34", {
      reviewVerdict: "pass",
      reviewSha: syncedHead,
      liveValidation: carriedProof(synced.head1, syncedHead),
    });
    await synced.at.service.publication.open("ab12cd34", {
      title: synced.prTitle,
      record: true,
    });
    const syncedPublished = synced.at.tasks.delivery.changePresentation(
      "ab12cd34",
      synced.branch,
    )?.published;
    expect(syncedPublished?.region).toBe(synced.getBody());
    expect(syncedPublished?.regionHash).toBe(
      createHash("sha256").update(synced.getBody()).digest("hex"),
    );
    expect(
      synced.at.tasks.delivery.changePresentation("ab12cd34", synced.branch)?.pipelineRecord,
    ).toBeUndefined();

    const world = await forkWorld({ checksReadRecord: false });
    const head2 = world.rebase();
    seedDelivery(world.at.tasks, "ab12cd34", {
      reviewVerdict: "pass",
      reviewSha: head2,
      liveValidation: carriedProof(world.head1, head2),
    });

    const beforeBody = world.getBody();
    expect(beforeBody).not.toContain(NO_MISTAKES_ATTESTATION_PREFIX);

    await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    const afterAppend = world.getBody();
    expect(afterAppend.startsWith(beforeBody)).toBe(true);
    expect(readRecord(afterAppend, head2)).toEqual({
      ok: true,
      live: { verdict: "go", live: 1, total: 1 },
    });
    expect(
      world.at.tasks.delivery.changePresentation("ab12cd34", world.branch)?.pipelineRecord,
    ).toBe(true);
  });

  it("converges the saved published region when a retry runs after a landed PATCH whose read-back failed", async () => {
    const world = await forkWorld({ checksReadRecord: true });
    const head2 = world.rebase();
    seedDelivery(world.at.tasks, "ab12cd34", {
      reviewVerdict: "pass",
      reviewSha: head2,
      liveValidation: carriedProof(world.head1, head2),
    });

    // Simulate a PATCH that lands on the host while read-back observes a transient mismatch,
    // leaving the live PR holding the refreshed record and the saved ledger still holding head1.
    let landedBody = "";
    world.setOnNextReadBack(() => {
      landedBody = world.getBody();
      world.setBody(`${landedBody}\n\ntransient read-back mismatch`);
    });
    const firstAttempt = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    expect(firstAttempt).toContain("did not read back as sent");
    expect(world.patches).toHaveLength(1);
    expect(readRecord(landedBody, head2)).toEqual({
      ok: true,
      live: { verdict: "go", live: 1, total: 1 },
    });
    expect(
      readPipelineAttestation(
        world.at.tasks.delivery.changePresentation("ab12cd34", world.branch)?.published?.region ??
          "",
      )?.head,
    ).toBe(world.head1);

    // Retry once the live PR holds the landed refreshed body: no second PATCH is sent and
    // the saved published region converges so the next story publish needs no manual-edit recovery.
    world.setBody(landedBody);
    const retry = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      record: true,
    });
    expect(retry).toContain("Refreshed the Careful review record in place");
    expect(world.patches).toHaveLength(1);
    const converged = world.at.tasks.delivery.changePresentation(
      "ab12cd34",
      world.branch,
    )?.published;
    expect(converged?.region).toBe(landedBody);
    expect(converged?.regionHash).toBe(createHash("sha256").update(landedBody).digest("hex"));

    // Prove the next story publication succeeds without refusing as a manual edit.
    const nextValidation = storyValidationOf(world.at.tasks.get("ab12cd34")?.delivery, head2, [
      { id: "decisions-form", scenario: "Decisions form", evidence: "Verified." },
    ]);
    world.at.tasks.delivery.updateChangePresentation(
      "ab12cd34",
      (current) => {
        const revision1 = current?.revisions[0];
        if (!current || !revision1) throw new Error("Expected saved story ledger");
        return {
          ...current,
          revisions: [
            ...current.revisions,
            {
              ...revision1,
              revision: 2,
              head: head2,
              title: "feat: add custom decision providers (v2)",
              ...(nextValidation ? { liveValidation: nextValidation } : {}),
            },
          ],
        };
      },
      world.branch,
    );
    const nextPublish = await world.at.service.publication.open("ab12cd34", {
      title: world.prTitle,
      presentation: 2,
    });
    expect(nextPublish).not.toContain("Someone edited");
    expect(nextPublish).toContain("is already open");
    expect(world.patches).toHaveLength(2);
    expect(readRecord(world.getBody(), head2)).toEqual({
      ok: true,
      live: { verdict: "go", live: 1, total: 1 },
    });
  });
});
