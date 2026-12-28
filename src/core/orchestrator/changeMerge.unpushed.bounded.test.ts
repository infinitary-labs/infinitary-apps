/**
 * Formal verification, bounded: a merge and the commits its task never
 * pushed (docs/delivery-rigor.md, "The unpushed commits are a typed
 * reading"; issue #3132). The rule: a merge goes out, or a change goes in
 * line for a batch, only while the task's working copy names no commit past
 * that version: asked now or, where it cannot be asked, as last read.
 *
 * Every case drives the real merge over a fresh record; the host and the
 * working copy's answers are stand-ins (mergeCard.unpushed.test.ts and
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

/** What the task's copy answers as the merge asks, null where nothing can. */
const COPIES = {
  "here, not in its place": { place: "here", answer: null },
  "on another computer that cannot say": { place: "there", answer: null },
  "on another computer, ahead": { place: "there", answer: ahead },
  "on another computer, with nothing ahead": { place: "there", answer: undefined },
} as const;

/** The last reading the record holds, by the pushed version it was taken against. */
const READINGS = {
  none: undefined,
  "of this version": HEAD,
  "of an earlier version": EARLIER,
} as const;

const SENDERS = ["an approved pull request", "a pull request", "a batch"] as const;

type Copy = (typeof COPIES)[keyof typeof COPIES];

/** A host whose pull request is open at `HEAD`, its checks green, and may merge. */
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

/** One merge asked for at `HEAD`; whether it went out or in line. */
async function merges(sender: (typeof SENDERS)[number], copy: Copy, pushed: string | undefined) {
  const copies: Pick<ChangeDeliveryOptions, "workspace" | "unpushed"> = {
    unpushed: async () => copy.answer,
    workspace: {
      lostCopy: () => (copy.place === "here" ? Promise.resolve(true) : undefined),
      reviewChangeReading: async () => {
        throw new Error("No review change is read here.");
      },
    },
  };
  const reading: Partial<TaskDelivery> = pushed
    ? { headSha: HEAD, unpushed: { pushed, ...ahead } }
    : { headSha: HEAD };
  const place = (tasks: TaskService) => {
    tasks.delivery.recordChangeEvidence(TASK, reading);
    if (copy.place === "there") tasks.placement.setDevice(TASK, "device-attic");
  };
  if (sender === "a batch") {
    const at = home({ copies });
    await at.confirmed();
    place(at.tasks);
    const outcome = await at.service.merges.merge(TASK, at.guard());
    await at.pass();
    return { went: at.open()?.members.map((change) => change.head) ?? [], outcome };
  }
  const forge = new OpenPull();
  const at = setup({ forge, copies });
  await insertDirectPrTask(at.tasks, at.repos);
  place(at.tasks);
  const outcome = await at.service.merges.merge(
    TASK,
    sender === "a pull request"
      ? undefined
      : { head: HEAD, prNumber: 23, unattended: true, beforeDispatch: () => undefined },
  );
  return {
    went: forge.calls
      .filter((call) => call.startsWith("putIn"))
      .map((call) => call.split(" ").at(-1)),
    outcome,
  };
}

describe("a merge while its task's working copy may hold commits never pushed", () => {
  for (const sender of SENDERS)
    it(`sends ${sender} only while no commit past it is known, in every bounded case`, async () => {
      const wrong: string[] = [];
      for (const [where, copy] of Object.entries(COPIES))
        for (const [which, pushed] of Object.entries(READINGS)) {
          const { went, outcome } = await merges(sender, copy, pushed);
          const held = copy.answer === null ? pushed === HEAD : copy.answer !== undefined;
          const says = outcome.text.includes(`1 commit past ${HEAD}`);
          if (went.join() !== (held ? "" : HEAD) || says !== held)
            wrong.push(`${where}, last reading ${which}: ${JSON.stringify({ went, outcome })}`);
        }
      expect(wrong).toEqual([]);
    });
});
