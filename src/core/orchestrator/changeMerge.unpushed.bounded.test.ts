/**
 * Formal verification: a merge and the commits its task never pushed
 * (docs/delivery-rigor.md, "The unpushed commits are a typed reading"; issue
 * #3132). The rule: a merge goes out, or a change goes in line for a batch,
 * only while the task's working copy names no commit past that version: asked
 * now or, while it is lost or its computer cannot say, as it last answered. A
 * task with no copy to ask names none.
 *
 * A copy on another computer replays every merge the checked design writes
 * (tests/proofs/unpushed-hold/UnpushedHold.lean) through the home's own reader
 * of that computer's reply and the real merge, over a fresh record: each tried
 * once with its check passed, and pairs of them, the first while it still runs.
 * A copy here is bounded the same way.
 * The host and the replies are stand-ins: workingCopies.test.ts holds a real
 * computer's replies to the same cases, and mergeCard.unpushed.test.ts and
 * placedWorkingCopies.test.ts read real copies.
 */

import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workingCopyOrders } from "@shared/workCopyOrders";
import { describe, expect, it } from "vitest";
import { copiesThere, THERE } from "../../../tests/helpers/copiesThere";
import { BRANCH, HEAD, home, REPO, STORY, TASK } from "../../../tests/helpers/ownBatchChangeHome";
import { FakeForge, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CONTRACT_CHANGES } from "../connection/contractChanges";
import type { ForgeChange, ForgePull } from "../forge";
import type { WorkingCopies } from "../helper/workingCopies";
import type { TaskDelivery } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";
import type { ChangeDeliveryOptions } from "./changeContext";

/** The commits the design's cases name. */
const COMMITS = {
  pushed: HEAD,
  newer: "9c41f7d2a6b8e0c3d5f1a7b9e2c4d6f8a0b1c3e5",
  earlier: "1d7e3b5a9c0f2e4d6b8a1c3e5f7092b4d6e8f0a1",
  started: "6b2f9d4e8a1c7350b9e6d2f4a8c1073b5e9d6f2a",
} as const;
type Named = keyof typeof COMMITS;

/** One merge in the design: the version its last reading was taken against, how that computer stands, and what follows. */
type Case = {
  hold: Named | null;
  peer: string;
  copy: string;
  reply:
    | "out of reach"
    | "refused"
    | { checkedOut?: Named; unpushed?: readonly Named[]; compared?: true };
  merges: boolean;
  after: Named | null;
};
const CASES: Case[] = readFileSync(
  join(__dirname, "../../../tests/proofs/unpushed-hold/cases.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));

const HOLDS = {
  none: null,
  "of this version": "pushed",
  "of an earlier version": "earlier",
} as const;
const SENDERS = ["an approved pull request", "a pull request", "a batch"] as const;
/** One copy for each reply an up-to-date computer in reach can give: commits ahead, none ahead, and no word that it compared. */
const REPLIES = ["newer commit", "older commit", "newer commit, git cannot compare"];
type Copies = Pick<ChangeDeliveryOptions, "workspace" | "unpushed">;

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

/** A merge at `HEAD` tried once after each of `each`, its checks passed at the last: what went, whether each try was held, and the version of the reading left. */
async function tries(
  sender: (typeof SENDERS)[number],
  hold: Named | null,
  { deviceId, copies, each }: { deviceId?: string; copies: Copies; each: (() => void)[] },
) {
  const worktreeDir = "/nowhere/infinitary-copy";
  const reading: Partial<TaskDelivery> = {
    headSha: HEAD,
    ...(hold
      ? { unpushed: { pushed: COMMITS[hold], head: COMMITS.newer, commits: [COMMITS.newer] } }
      : {}),
  };
  const seed = (tasks: TaskService) => {
    tasks.delivery.recordChangeEvidence(TASK, reading);
    if (deviceId) tasks.placement.setDevice(TASK, deviceId);
  };
  const run = async (forge: FakeForge, merge: () => Promise<{ text: string }>) => {
    const held: boolean[] = [];
    for (const [index, next] of each.entries()) {
      next();
      forge.states = index === each.length - 1 ? ["success"] : ["pending"];
      held.push((await merge()).text.includes(`1 commit past ${HEAD}`));
    }
    return held;
  };
  const left = (tasks: TaskService) => tasks.get(TASK)?.delivery?.unpushed?.pushed;
  if (sender === "a batch") {
    const at = home({ copies, worktreeDir });
    await at.confirmed();
    seed(at.tasks);
    const held = await run(at.forge, () => at.service.merges.merge(TASK, at.guard()));
    const after = left(at.tasks);
    await at.pass();
    return { went: at.open()?.members.map((change) => change.head) ?? [], held, after };
  }
  const forge = new OpenPull();
  const at = setup({ forge, copies });
  // In the record alone: a repository made with git for every case takes seconds on a busy computer.
  seedProject(at.db, {
    id: REPO,
    name: "meter",
    path: tmpdir(),
    origin: "https://github.com/x/y.git",
    delivery: "direct-pr",
  });
  insertTask(at.tasks, { repoId: REPO, worktreeDir });
  seed(at.tasks);
  const guard = { head: HEAD, prNumber: 23, unattended: true, beforeDispatch: () => undefined };
  const held = await run(forge, () =>
    at.service.merges.merge(TASK, sender === "a pull request" ? undefined : guard),
  );
  const went = forge.calls
    .filter((call) => call.startsWith("putIn"))
    .map((call) => call.split(" ").at(-1));
  return { went, held, after: left(at.tasks) };
}

describe("a merge while its task's copy on another computer may hold commits never pushed", () => {
  /** The home's reader over a computer that stands as the design's case says. */
  function there() {
    let now: Case | undefined;
    const status = async () => {
      if (!now || now.reply === "out of reach" || now.reply === "refused")
        throw new Error("The working copy cannot be read.");
      const { checkedOut, unpushed, compared } = now.reply;
      const tip = checkedOut && COMMITS[checkedOut];
      return workingCopyOrders["inf:working-copy:status"].response.parse({
        present: !!tip,
        dirty: false,
        unlandedCommits: 0,
        ...(tip ? { checkedOut: { branch: BRANCH, head: tip } } : {}),
        ...(tip && unpushed
          ? { unpushed: { head: tip, commits: unpushed.map((name) => COMMITS[name]) } }
          : {}),
        ...(compared ? { compared } : {}),
      });
    };
    const dataDir = scratchDir("infinitary-there-");
    const readBy = (without: readonly string[]) =>
      copiesThere({
        dataDir,
        copies: { worktreesDir: join(dataDir, "worktrees"), status } as unknown as WorkingCopies,
        records: () => ({ deviceId: THERE }),
        inReach: () => now?.reply !== "out of reach",
        changes: CONTRACT_CHANGES.names.filter((name) => !without.includes(name)),
      });
    const readers = new Map([
      ["current", readBy([])],
      ["before working-copy-compared", readBy(["working-copy-compared"])],
      ["before working-copy-unpushed", readBy(["working-copy-compared", "working-copy-unpushed"])],
    ]);
    const unpushed: Copies["unpushed"] = async (taskId, pushed) => {
      const reader = readers.get(now?.peer ?? "");
      if (!reader) throw new Error(`No computer stands ${now?.peer}.`);
      return reader.unpushedThere(taskId, pushed);
    };
    const stands = (one: Case) => () => {
      now = one;
    };
    return { unpushed, stands };
  }

  /** The tries made from one last reading, in groups small enough for a test's time limit on a busy computer. */
  function groups(hold: Named | null): Record<string, { orders: Case[][]; count: number }> {
    const from = (version: Named | null) => CASES.filter((one) => one.hold === version);
    const once = (peer: string) => from(hold).flatMap((one) => (one.peer === peer ? [[one]] : []));
    const away = (one: Case) => one.reply === "out of reach";
    const replies = (one: Case) => !away(one) && REPLIES.includes(one.copy);
    const current = (version: Named | null) =>
      from(version).filter((one) => one.peer === "current" && one.reply !== "refused");
    // A first try sends nothing while the check runs, so the next starts from the reading it left.
    const twice = (first: (one: Case) => boolean, second: (one: Case) => boolean) =>
      current(hold).flatMap((one) =>
        first(one) ? current(one.after).flatMap((then) => (second(then) ? [[one, then]] : [])) : [],
      );
    return {
      "asked once of a current computer": { orders: once("current"), count: 9 },
      "asked once before working-copy-compared": {
        orders: once("before working-copy-compared"),
        count: 7,
      },
      "asked once before working-copy-unpushed": {
        orders: once("before working-copy-unpushed"),
        count: 7,
      },
      "each reply after each": { orders: twice(replies, replies), count: REPLIES.length ** 2 },
      "out of reach after each": { orders: twice(() => true, away), count: 8 },
    };
  }

  for (const sender of SENDERS)
    for (const [which, hold] of Object.entries(HOLDS))
      for (const [group, { orders, count }] of Object.entries(groups(hold)))
        it(`sends ${sender} as the checked design does, its last reading ${which}, ${group}`, async () => {
          expect(orders).toHaveLength(count);
          const { unpushed, stands } = there();
          const wrong: string[] = [];
          for (const order of orders) {
            const last = order.at(-1) as Case;
            const { went, held, after } = await tries(sender, hold, {
              deviceId: THERE,
              copies: { unpushed, workspace: undefined },
              each: order.map(stands),
            });
            if (
              went.join() !== (last.merges ? HEAD : "") ||
              held.join() !== order.map((one) => !one.merges).join() ||
              after !== (last.after ? COMMITS[last.after] : undefined)
            )
              wrong.push(
                `${order.map((one) => `${one.peer}, ${one.copy}, ${JSON.stringify(one.reply)}`).join(", then ")}: went ${went}, held ${held}, left ${after}`,
              );
          }
          expect(wrong).toEqual([]);
        });
});

describe("a merge while its task's copy here may hold commits never pushed", () => {
  const ANSWERS = ["not in its place", "no copy"] as const;
  type Answer = (typeof ANSWERS)[number];

  for (const sender of SENDERS)
    for (const [which, hold] of Object.entries(HOLDS))
      it(`sends ${sender} only while no commit past it is known, its last reading ${which}, in every bounded case`, async () => {
        let answer: Answer = "no copy";
        const copies: Copies = {
          unpushed: undefined,
          workspace: {
            lostCopy: () => Promise.resolve(answer === "not in its place"),
            reviewChangeReading: async () => {
              throw new Error("No review change is read here.");
            },
          },
        };
        const orders: Answer[][] = ANSWERS.flatMap((first) => [
          [first],
          ...ANSWERS.map((then) => [first, then]),
        ]);
        const wrong: string[] = [];
        for (const answers of orders) {
          const each = answers.map((next) => () => {
            answer = next;
          });
          const { went, held } = await tries(sender, hold, { copies, each });
          const want = answers.map((next) => hold === "pushed" && next === "not in its place");
          if (went.join() !== (want.at(-1) ? "" : HEAD) || held.join() !== want.join())
            wrong.push(`${answers.join(", then ")}: went ${went}, held ${held}`);
        }
        expect(wrong).toEqual([]);
      });
});
