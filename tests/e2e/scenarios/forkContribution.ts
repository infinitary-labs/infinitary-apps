import { resolve } from "node:path";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { isTaskRequest, sinceLastUser } from "../providerRequest";

export const CONTRIBUTION_TASK = "contribute through sample-project fork";
export const CONTRIBUTION_TITLE = "docs: update the contribution example";
export const READ_CONTRIBUTION_STATUS = "read the maintainers' latest status";
const low = { level: "low" as const, why: "A disposable example with no external dependencies" };
const risk = {
  blast: low,
  behavior: low,
  undo: low,
  evidence: low,
  sensitivity: low,
  novelty: low,
  deps: low,
};

/** A real commit of `text` to the example, pushed to the task branch's fork, answering its base and head. */
function commitAndPush(text: string, subject: string, picture = false): ScriptedCall {
  return {
    name: "bash",
    args: {
      command:
        (picture
          ? `cp ${JSON.stringify(resolve("tests/e2e/fixtures/contribution-picture.png"))} contribution-picture.png; `
          : "") +
        `BASE=$(git rev-parse HEAD); printf '${text}\\n' > README.md; git add README.md; git -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm '${subject}' && git push -q origin HEAD && printf 'BASE=%s\\nHEAD=%s\\n' "$BASE" "$(git rev-parse HEAD)"`,
      description: "Commit and push the disposable contribution",
    },
  };
}

function pushedCommits(last: string): { base: string; head: string } {
  const base = last.match(/BASE=([a-f0-9]{40})/)?.[1] ?? "";
  const head = last.match(/HEAD=([a-f0-9]{40})/)?.[1] ?? "";
  if (!base || !head)
    throw new Error(`The real contribution command did not return its commits: ${last}`);
  return { base, head };
}

function preparedRevision(last: string): number {
  const revision = Number(last.match(/Prepared presentation (\d+)/)?.[1]);
  if (!revision) throw new Error(`The contribution story was not prepared: ${last}`);
  return revision;
}

/** Approved D: a scripted contributor uses the real commit, publication, checks and card boundaries. */
export const forkContribution: Scenario = () => {
  let stage = 0;
  let head = "";
  let base = "";
  let revision = 0;
  return ({ body, isFirstmate, wantsStream, latestUserTail }) => {
    if (isFirstmate || !wantsStream || !isTaskRequest(body, CONTRIBUTION_TASK)) return undefined;
    const results = sinceLastUser(body).results;
    const last = results.at(-1) ?? "";
    if (stage >= 6 && latestUserTail.includes(READ_CONTRIBUTION_STATUS))
      return results.length === 0
        ? { calls: [{ name: "check_change", args: {} }] }
        : { text: "The host's confirmed outcome is shown on the contribution note." };
    switch (stage++) {
      case 0:
        return {
          calls: [
            commitAndPush(
              "A contribution from the fork.",
              "docs: update contribution example",
              true,
            ),
          ],
        };
      case 1: {
        ({ base, head } = pushedCommits(last));
        return {
          calls: [
            {
              name: "prepare_change",
              args: {
                story: {
                  title: CONTRIBUTION_TITLE,
                  base,
                  head,
                  publishable: true,
                  why: ["The example needs a contribution."],
                  whatChanged: ["Updated the disposable example."],
                  before: ["The example held its original text."],
                  after: ["The task branch holds the contribution."],
                  views: [
                    {
                      id: "contribution-picture",
                      caption: "Contribution picture",
                      kind: "new",
                      before: [],
                      after: [
                        {
                          path: "contribution-picture.png",
                          alt: "A cyan panel with a dark cross",
                          inspected: true,
                          captureHead: head,
                          faults: [],
                        },
                      ],
                    },
                  ],
                  checked: [
                    {
                      check: "Real task branch push",
                      result: "The fork accepted the contribution commit.",
                    },
                  ],
                  verification: ["The task committed the example and pushed its task branch."],
                  risk,
                  requiredActions: [],
                  unfinished: [],
                },
              },
            },
          ],
        };
      }
      case 2:
        revision = preparedRevision(last);
        return {
          calls: [
            { name: "open_change", args: { title: CONTRIBUTION_TITLE, presentation: revision } },
          ],
        };
      case 3:
        if (!last.includes("waits for the original project's maintainers"))
          throw new Error(`The contribution did not open upstream: ${last}`);
        return { calls: [{ name: "check_change", args: {} }] };
      case 4:
        return {
          calls: [
            {
              name: "emit_card",
              args: {
                title: CONTRIBUTION_TITLE,
                presentation: revision,
                actions: [{ id: "merge", effect: { kind: "merge", after: "close" } }],
              },
            },
          ],
        };
      case 5:
        if (!last.includes("maintainers"))
          throw new Error(`The host did not refuse a contributor merge: ${last}`);
        return {
          calls: [
            {
              name: "emit_card",
              args: { title: CONTRIBUTION_TITLE, presentation: revision, actions: [] },
            },
            {
              name: "report",
              args: {
                summary: "The contribution waits for its maintainers",
                text: "Intent\nContribute an example.\n\nWhat changed\nUpdated the disposable example.\n\nVerified\nCommitted and pushed its task branch, opened upstream, and read its checks.\n\nRisk\nLow: disposable example.\n\nNot done\nThe maintainers review and merge it.",
              },
            },
          ],
        };
      default:
        return { text: "The contribution follows its maintainers' review without a merge action." };
    }
  };
};

export const REPUBLISH_TASK = "republish the sample-project contribution after a push";
/** The second story's change, as its description shows it, before the sentence's escaped period. */
export const REPUBLISHED_CHANGE = "Named the second example step";

function textStory(base: string, head: string, whatChanged: string): ScriptedCall {
  return {
    name: "prepare_change",
    args: {
      story: {
        title: CONTRIBUTION_TITLE,
        base,
        head,
        publishable: true,
        why: ["The example needs a contribution."],
        whatChanged: [whatChanged],
        before: ["The example held its original text."],
        after: ["The task branch holds the contribution."],
        views: [],
        noPicture: "This contribution changes example text only.",
        checked: [
          { check: "Real task branch push", result: "The fork accepted the contribution commit." },
        ],
        verification: ["The task committed the example and pushed its task branch."],
        risk,
        requiredActions: [],
        unfinished: [],
      },
    },
  };
}

/**
 * A contribution the crewmate names by its number after opening it, then
 * pushes again: its story goes into the same upstream pull request's
 * description, as the task's own change, never into a contributor comment.
 */
export const contributionAfterPush: Scenario = () => {
  let stage = 0;
  let base = "";
  let number = 0;
  return ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !isTaskRequest(body, REPUBLISH_TASK)) return undefined;
    const last = sinceLastUser(body).results.at(-1) ?? "";
    switch (stage++) {
      case 0:
        return {
          calls: [
            commitAndPush("A contribution from the fork.", "docs: update contribution example"),
          ],
        };
      case 1: {
        const pushed = pushedCommits(last);
        base = pushed.base;
        return { calls: [textStory(base, pushed.head, "Updated the disposable example.")] };
      }
      case 2:
        return {
          calls: [
            {
              name: "open_change",
              args: { title: CONTRIBUTION_TITLE, presentation: preparedRevision(last) },
            },
          ],
        };
      case 3:
        number = Number(last.match(/^Opened pull request #(\d+)/)?.[1]);
        if (!number) throw new Error(`The contribution did not open upstream: ${last}`);
        return { calls: [{ name: "check_change", args: { pull: number } }] };
      case 4:
        if (!last.includes("Merge review mr") || last.includes("contributor's fork"))
          throw new Error(`The contribution's own pull request read as a contributor's: ${last}`);
        return {
          calls: [commitAndPush("A contribution from the fork, step two.", "docs: name step two")],
        };
      case 5:
        return { calls: [textStory(base, pushedCommits(last).head, `${REPUBLISHED_CHANGE}.`)] };
      case 6:
        return {
          calls: [
            {
              name: "open_change",
              args: { title: CONTRIBUTION_TITLE, presentation: preparedRevision(last) },
            },
          ],
        };
      case 7:
        if (!last.includes(`pull request #${number}`))
          throw new Error(`The story did not go to pull request #${number}: ${last}`);
        return { text: "The contribution's story names its pushed version." };
      default:
        return { text: "The contribution waits for its maintainers." };
    }
  };
};
