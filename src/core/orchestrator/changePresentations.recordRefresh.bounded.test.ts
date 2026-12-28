import { describe, expect, it, vi } from "vitest";
import { arrange, BRANCH, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { freshDatabase } from "../../../tests/helpers/database";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { readPipelineAttestation } from "../forge";
import { RepoRegistry } from "../workspace/repoRegistry";
import { ChangeContext } from "./changeContext";

// Intent: formal verification of in-place Careful review record refresh (Rule 3, exhaustive bounded check).
// Rule: ChangePresentations.refreshRecord sends a description-only update
// (title undefined) if and only if the host is github.com, storyInComment is
// false, the pull request has a confirmed published saved story for its own
// number, the committed, pushed and pull-request heads all match, and
// independent review plus accepted live validation cover that exact head.
// Bound: every combination of the 5 state dimensions (3 hosts x 2 comment modes
// x 4 story states x 4 head alignments x 3 attestation states = 288 cases).

const HOSTS = ["github.com", "github.enterprise.test", "gitlab.com"] as const;
const COMMENT_MODES = [false, true] as const;
const STORY_STATES = ["confirmed", "missing", "uncertain", "wrong-number"] as const;
const HEAD_MODES = ["aligned", "committed-differs", "remote-differs", "pr-differs"] as const;
const ATTESTATION_MODES = ["attested", "unattested", "no-validation"] as const;

const NEXT_HEAD = "f731a1293a8a685b38c9fff6000ecd4a2806f07f";
const OTHER_HEAD = "9999999999999999999999999999999999999999";

describe("bounded: ChangePresentations.refreshRecord writes iff every host, story, head and attestation precondition holds", () => {
  it("checks all 288 combinations of host, comment mode, story state, head alignment and attestation", async () => {
    const at = await arrange();
    await at.prepare();
    await at.publish();
    const publishedLedger = at.tasks.delivery.changePresentation(TASK, BRANCH);
    if (!publishedLedger) throw new Error("Expected published story ledger");
    const confirmedLedger = structuredClone(publishedLedger);
    const context = new ChangeContext({
      tasks: at.tasks,
      repos: new RepoRegistry(freshDatabase()),
      forgeFor: () => at.forge,
    });
    let total = 0;
    let allowed = 0;

    for (const host of HOSTS) {
      for (const storyInComment of COMMENT_MODES) {
        for (const storyState of STORY_STATES) {
          for (const headMode of HEAD_MODES) {
            for (const attestation of ATTESTATION_MODES) {
              total++;
              at.update.mockClear();

              const destination =
                host === "gitlab.com"
                  ? {
                      kind: "hosted" as const,
                      host,
                      projectId: "1",
                      fullName: "acme/app",
                      visibility: "private" as const,
                      format: "gitlab" as const,
                      media: "native" as const,
                    }
                  : {
                      kind: "hosted" as const,
                      host,
                      projectId: "1",
                      fullName: "acme/app",
                      visibility: "private" as const,
                      format: "github" as const,
                      media: "native" as const,
                    };

              at.forge.storyDestination = async () => destination;
              at.forge.storyInComment = storyInComment;
              at.tasks.delivery.updateChangePresentation(
                TASK,
                () => {
                  if (storyState === "missing") return { revisions: [], receipts: [] };
                  const base = structuredClone(confirmedLedger);
                  const revisions = base.revisions.map((story) => ({
                    ...story,
                    destination,
                  }));
                  if (storyState === "uncertain")
                    return {
                      ...base,
                      revisions,
                      publication: base.publication
                        ? { ...base.publication, state: "uncertain" as const }
                        : undefined,
                    };
                  if (storyState === "wrong-number")
                    return {
                      ...base,
                      revisions,
                      published: base.published ? { ...base.published, number: 999 } : undefined,
                      publication: base.publication
                        ? { ...base.publication, number: 999 }
                        : undefined,
                    };
                  return { ...base, revisions };
                },
                BRANCH,
              );

              const committed = headMode === "committed-differs" ? OTHER_HEAD : NEXT_HEAD;
              const remote = headMode === "remote-differs" ? OTHER_HEAD : NEXT_HEAD;
              const prHead = headMode === "pr-differs" ? OTHER_HEAD : NEXT_HEAD;
              at.setHead(committed);
              at.readHead.mockResolvedValue(committed);
              at.forge.branchHead = vi.fn(async () => remote);
              const beforeBody =
                "## Live description\r\n\r\n![Shot](https://github.com/user-attachments/assets/11111111-1111-4111-8111-111111111111)";
              at.change = {
                number: 1,
                branch: BRANCH,
                headSha: prHead,
                url: "https://github.com/acme/app/pull/1",
                title: "feat: original PR title",
                body: beforeBody,
              };

              seedDelivery(at.tasks, TASK, {
                reviewVerdict: attestation === "unattested" ? undefined : "pass",
                reviewSha: attestation === "unattested" ? HEAD : NEXT_HEAD,
                liveValidation:
                  attestation === "no-validation" ? undefined : noSurfaceProof(NEXT_HEAD),
              });

              const expectedRefusal = (): string | null => {
                if (storyInComment)
                  return "A contributor review keeps the contributor's description unchanged; it has no review record to refresh.";
                if (host !== "github.com")
                  return "Only github.com pull requests carry Infinitary's Careful review record.";
                if (storyState === "uncertain")
                  return "Resolve the uncertain story publication before refreshing the Careful review record.";
                if (storyState === "missing")
                  return "This pull request has no published saved story yet. Prepare and publish its story before refreshing its review record.";
                if (storyState === "wrong-number")
                  return "Another pull request is open for this branch. Refusing to update its review record.";
                if (prHead !== committed)
                  return `The open pull request is at ${prHead}, not the current committed version ${committed}. Push the committed version before refreshing its review record.`;
                if (remote !== committed)
                  return "The pushed code does not match the current committed version. Push the reviewed version before refreshing its review record.";
                if (attestation !== "attested")
                  return `The current version ${NEXT_HEAD} needs a passed independent review and accepted live validation before its Careful review record can be refreshed.`;
                return null;
              };

              const refusal = expectedRefusal();
              const run = () =>
                at.service.refreshRecord(TASK, at.forge, BRANCH, {
                  attests: context.attestsAt(TASK),
                  record: true,
                });

              if (refusal === null) {
                allowed++;
                const updated = await run();
                expect(at.update).toHaveBeenCalledTimes(1);
                // Description-only: title argument must stay undefined.
                expect(at.update.mock.calls[0]?.[2]).toBeUndefined();
                expect(readPipelineAttestation(updated.body ?? "")?.head).toBe(NEXT_HEAD);
              } else {
                await expect(run()).rejects.toThrow(refusal);
                expect(at.update).not.toHaveBeenCalled();
                expect(at.change.body).toBe(beforeBody);
              }
            }
          }
        }
      }
    }

    expect(total).toBe(288);
    expect(allowed).toBe(1);
  });
});
