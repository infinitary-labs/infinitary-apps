import { expect, it, vi } from "vitest";
import { fakeClockEachTest } from "../../../tests/helpers/firstmateHarness";
import { NO_CONNECTION, triesInstall } from "../../../tests/helpers/firstmateTries";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

/**
 * The rules (docs/firstmate-runaway-hardening.md, point 5; docs/inbox.md, "The
 * honest retry"): the lane stops exactly when its model left two answers in a
 * row unfinished, whatever outages came between them, and nothing but Retry
 * or a message starts a try then; and while it waits out a failure, only the
 * passing of its wait, a message or Retry starts one.
 *
 * A bounded check on the real agent, its lane and its database: after one
 * unfinished answer, every order of three steps out of the ten below. The
 * expected tries and stops are counted here from the rules' sentences.
 */
type End = "answered" | "unfinished" | "silent" | "slept" | "unreached" | "command" | "failed";
type Step = { by: "time" | "message" | "wake" | "restart" | "retry"; end: End };
const STEPS: readonly Step[] = [
  { by: "time", end: "answered" },
  { by: "time", end: "unfinished" },
  { by: "time", end: "silent" },
  { by: "time", end: "slept" },
  { by: "time", end: "unreached" },
  { by: "time", end: "command" },
  { by: "wake", end: "failed" },
  { by: "restart", end: "failed" },
  { by: "message", end: "unfinished" },
  { by: "retry", end: "unfinished" },
];
const LENGTH = 3;

function* orders(length: number): Generator<Step[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of orders(length - 1)) for (const step of STEPS) yield [...rest, step];
}

type Install = ReturnType<typeof triesInstall>;

async function ends(t: Install, end: End): Promise<void> {
  if (end === "answered") await t.answer();
  else if (end === "failed") await t.fail(NO_CONNECTION);
  else if (end === "command")
    await t.cut("silent", "Turn timed out after 20 minutes waiting on the app command tasks");
  else await t.cut(end);
}

it("stops exactly after two unfinished answers in a row, and a waiting lane tries only when it is due or asked", async () => {
  let checked = 0;
  for (const order of orders(LENGTH)) {
    checked += 1;
    let t = triesInstall();
    await t.say("which tasks are open?");
    await t.cut("unfinished");
    let unfinished = 1;
    let waiting = true;
    let stuck = false;
    let card = true;
    const told: string[] = [];
    for (const { by, end } of order) {
      told.push(`${by} ${end}`);
      const said = told.join(" -> ");
      const before = t.prompts().length;
      let asked: boolean;
      if (by === "restart") {
        t.agent.dispose();
        t = triesInstall({ db: t.db });
        // Three restarts in a row stay within the shortest wait.
        await t.awake(20_000);
        expect(t.prompts(), said).toHaveLength(0);
        continue;
      }
      if (by === "time" && (waiting || stuck)) {
        await t.awake(20 * 60_000);
        asked = !stuck;
      } else if (by === "wake") {
        await t.wake(`check the build ${told.length}`);
        asked = !waiting && !stuck;
      } else if (by === "retry") {
        // A turn cut on an app command leaves no card to press.
        if (!card) continue;
        await t.retry();
        asked = true;
        unfinished = 0;
      } else {
        await t.say(`are you there? ${told.length}`);
        asked = true;
      }
      expect(t.prompts().length - before, said).toBe(asked ? 1 : 0);
      if (!asked) continue;
      if (stuck) unfinished = 0;
      await ends(t, end);
      if (end === "answered") unfinished = 0;
      if (end === "unfinished") unfinished += 1;
      stuck = unfinished >= 2;
      waiting = end !== "answered" && !stuck;
      card = end !== "answered" && (card || end !== "command");
      expect(t.stuck(), said).toBe(stuck);
      expect(t.prompts().length - before, said).toBe(1);
    }
    t.db.close();
    t.agent.dispose();
    if (checked % 20 === 0) await freeSpentMemory();
  }
  expect(checked).toBe(STEPS.length ** LENGTH);
}, 450_000);
