/**
 * Formal verification, bounded: a merge and the commits its task never
 * pushed (docs/delivery-rigor.md, "The unpushed commits are a typed
 * reading"; issue #3132). The rule: a merge goes out, or a change goes in
 * line for a batch, only while the task's working copy names no commit past
 * that version: asked now or, while it is lost or its computer cannot say,
 * as it last answered. A task with no copy to ask names none.
 *
 * Every case drives the real merge over a fresh record: tried once with its
 * check passed, or first while the check still runs. The host and the
 * copy's answers are stand-ins (mergeCard.unpushed.test.ts and
 * placedWorkingCopies.test.ts read real ones).
 */

import type { Unpushed } from "@shared/workCopies";
import { describe, expect, it } from "vitest";
import { BRANCH, HEAD, home, STORY, TASK } from "../../../tests/helpers/ownBatchChangeHome";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import type { ForgeChange, ForgePull } from "../forge";
import type { TaskDelivery } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { ChangeDeliveryOptions } from "./changeContext";

const NEWER = "9c41f7d2a6b8e0c3d5f1a7b9e2c4d6f8a0b1c3e5";
const EARLIER = "1d7e3b5a9c0f2e4d6b8a1c3e5f7092b4d6e8f0a1";
const ahead: Unpushed = { head: NEWER, commits: [NEWER] };

/** What the copy answers as a merge asks, by the computer it is on. */
const ANSWERS = {
  "on another computer": ["ahead", "nothing ahead", "cannot say"],
  here: ["not in its place", "no copy"],
} as const;
type Place = keyof typeof ANSWERS;
type Answer = (typeof ANSWERS)[Place][number];

/** The last reading the record holds, by the pushed version it was taken against. */
const READINGS = {
  none: undefined,
  "of this version": HEAD,
  "of an earlier version": EARLIER,
} as const;

const SENDERS = ["an approved pull request", "a pull request", "a batch"] as const;

/** Whether each try is held, from the last reading and the copy's answers alone. */
function held(pushed: string | undefined, answers: readonly Answer[]): boolean[] {
  let known = pushed === HEAD;
  return answers.map((answer) => {
    if (answer === "ahead") known = true;
    if (answer === "nothing ahead") known = false;
    return known && answer !== "no copy";
  });
}

/** A host whose pull request is open at `HEAD` and may merge once its checks pass. */
class OpenPull extends FakeForge {
  override change: ForgeChange = {
    number: 23,
    url: "https://github.com/x/y/pull/23",
    branch: BRANCH,
    headSha: HEAD,
    title: STORY.title,
  };
  async pull(number: number): Promise<ForgePull> {
    return {
      number,
      state: "open",
      merged: false,
      headSha: HEAD,
      base: "main",
      branch: BRANCH,
      headRepo: "x/y",
      title: STORY.title,
      readiness: "clean",
    };
  }
}

/** A merge at `HEAD` tried once for each answer, the checks passed at the last: what went, and each try's words. */
async function tries(
  sender: (typeof SENDERS)[number],
  place: Place,
  pushed: string | undefined,
  answers: readonly Answer[],
) {
  let answer: Answer = answers[0] as Answer;
  const worktreeDir = "/nowhere/infinitary-copy";
  const copies: Pick<ChangeDeliveryOptions, "workspace" | "unpushed"> = {
    unpushed: async () =>
      answer === "ahead" ? ahead : answer === "nothing ahead" ? undefined : null,
    workspace: {
      lostCopy: () => Promise.resolve(answer === "not in its place"),
      reviewChangeReading: async () => {
        throw new Error("No review change is read here.");
      },
    },
  };
  const reading: Partial<TaskDelivery> = pushed
    ? { headSha: HEAD, unpushed: { pushed, ...ahead } }
    : { headSha: HEAD };
  const seed = (tasks: TaskService) => {
    tasks.delivery.recordChangeEvidence(TASK, reading);
    if (place === "on another computer") tasks.placement.setDevice(TASK, "device-attic");
  };
  const run = async (forge: FakeForge, merge: () => Promise<{ text: string }>) => {
    const said: string[] = [];
    for (const [index, next] of answers.entries()) {
      answer = next;
      forge.states = index === answers.length - 1 ? ["success"] : ["pending"];
      said.push((await merge()).text);
    }
    return said;
  };
  if (sender === "a batch") {
    const at = home({ copies, worktreeDir });
    await at.confirmed();
    seed(at.tasks);
    const said = await run(at.forge, () => at.service.merges.merge(TASK, at.guard()));
    await at.pass();
    return { went: at.open()?.members.map((change) => change.head) ?? [], said };
  }
  const forge = new OpenPull();
  const at = setup({ forge, copies });
  await insertDirectPrTask(at.tasks, at.repos, { worktreeDir });
  seed(at.tasks);
  const guard = { head: HEAD, prNumber: 23, unattended: true, beforeDispatch: () => undefined };
  const said = await run(forge, () =>
    at.service.merges.merge(TASK, sender === "a pull request" ? undefined : guard),
  );
  const went = forge.calls
    .filter((call) => call.startsWith("putIn"))
    .map((call) => call.split(" ").at(-1));
  return { went, said };
}

describe("a merge while its task's working copy may hold commits never pushed", () => {
  for (const sender of SENDERS)
    for (const place of Object.keys(ANSWERS) as Place[])
      for (const [which, pushed] of Object.entries(READINGS))
        it(`sends ${sender} only while no commit past it is known, its copy ${place} and its last reading ${which}, in every bounded case`, async () => {
          const orders: Answer[][] = ANSWERS[place].flatMap((first) => [
            [first],
            ...ANSWERS[place].map((then) => [first, then]),
          ]);
          const wrong: string[] = [];
          for (const answers of orders) {
            const { went, said } = await tries(sender, place, pushed, answers);
            const want = held(pushed, answers);
            const holds = said.map((text) => text.includes(`1 commit past ${HEAD}`));
            if (went.join() !== (want.at(-1) ? "" : HEAD) || holds.join() !== want.join())
              wrong.push(`${answers.join(", then ")}: ${went} ${said}`);
          }
          expect(wrong).toEqual([]);
        });
});
