import { describe, expect, it } from "vitest";
import { fakeClockEachTest, tick } from "../../../tests/helpers/firstmateHarness";
import {
  type CUT,
  NO_CONNECTION,
  REQUEST_LIMIT,
  triesInstall,
} from "../../../tests/helpers/firstmateTries";

fakeClockEachTest();

const MIN = 60_000;
const STOPPED = "will not try again until you press Retry";

describe("the first mate stops only when its model will not finish", () => {
  it("stops after two unfinished answers in a row, whichever bound or provider cut them", async () => {
    for (const words of [
      "Response incomplete: max_time_limit",
      "Error Code null: Internal error during token generation",
      "Answer kept running past the 8192-token limit",
    ]) {
      const t = triesInstall();
      await t.say("which tasks are open?");
      await t.fail(words);
      expect(t.stuck(), words).toBe(false);
      expect(t.card()?.body).not.toContain(STOPPED);
      await t.awake(2 * MIN);
      expect(t.prompts(), words).toHaveLength(2);
      await t.fail(words);
      expect(t.stuck(), words).toBe(true);
      expect(t.card()?.body).toContain(STOPPED);
      await t.awake(40 * MIN);
      await t.wake("check the build");
      expect(t.prompts(), words).toHaveLength(2);
      t.agent.dispose();
    }
  });

  it.each(["silent", "slept", "unreached"] satisfies (keyof typeof CUT)[])(
    "never stops on a request cut %s, and keeps the count an unfinished answer left",
    async (how) => {
      const t = triesInstall();
      await t.say("which tasks are open?");
      for (let n = 1; n <= 4; n += 1) {
        await t.cut(how);
        expect(t.stuck()).toBe(false);
        await t.awake(20 * MIN);
        expect(t.prompts()).toHaveLength(n + 1);
      }
      await t.cut("unfinished");
      await t.awake(20 * MIN);
      await t.cut(how);
      await t.awake(20 * MIN);
      await t.cut("unfinished");
      expect(t.stuck()).toBe(true);
    },
  );

  it("takes back the count at a finished answer", async () => {
    const t = triesInstall();
    await t.say("one");
    await t.cut("unfinished");
    await t.awake(2 * MIN);
    await t.answer();
    await t.say("two");
    await t.cut("unfinished");
    expect(t.stuck()).toBe(false);
  });

  it("counts no turn cut while it waited on an app command", async () => {
    const t = triesInstall();
    await t.say("one");
    for (let n = 1; n <= 3; n += 1) {
      await t.cut("silent", "Turn timed out after 20 minutes waiting on the app command tasks");
      expect(t.stuck()).toBe(false);
      await t.awake(20 * MIN);
      expect(t.prompts()).toHaveLength(n + 1);
    }
  });

  it("stays stopped across a restart, until a message gets one try with the words it kept", async () => {
    const first = triesInstall();
    await first.say("which tasks are open?");
    await first.cut("unfinished");
    await first.awake(2 * MIN);
    await first.cut("unfinished");
    first.agent.dispose();

    const t = triesInstall({ db: first.db });
    await t.awake(20 * MIN);
    expect(t.prompts()).toHaveLength(0);
    await t.say("are you there?");
    expect(t.prompts()).toHaveLength(1);
    await t.cut("unfinished");
    // The stop was answered, so this is the first of a new pair.
    expect(t.stuck()).toBe(false);
    await t.awake(2 * MIN);
    expect(t.prompts().join("\n")).toContain("which tasks are open?");
  });

  it("carries one unfinished answer across a restart", async () => {
    const first = triesInstall();
    await first.say("which tasks are open?");
    await first.cut("unfinished");
    first.agent.dispose();
    const t = triesInstall({ db: first.db });
    await t.awake(2 * MIN);
    await t.cut("unfinished");
    expect(t.stuck()).toBe(true);
  });

  it("goes on at Retry", async () => {
    const t = triesInstall();
    await t.say("which tasks are open?");
    await t.cut("unfinished");
    await t.awake(2 * MIN);
    await t.cut("unfinished");
    await t.retry();
    expect(t.stuck()).toBe(false);
    expect(t.prompts()).toHaveLength(3);
    expect(t.prompts()[2]).toContain("which tasks are open?");
  });
});

describe("the first mate's lane waits out an outage as one", () => {
  it("tries 90 seconds after a failure, then 3, 5, 10 and 15 minutes after each, and every 15", async () => {
    const t = triesInstall();
    await t.say("which tasks are open?");
    for (const [n, wait] of [1.5, 3, 5, 10, 15, 15].entries()) {
      await t.fail(NO_CONNECTION);
      await t.awake(wait * MIN - MIN / 2);
      expect(t.prompts(), `before try ${n + 1}`).toHaveLength(n + 1);
      await t.awake(MIN / 2);
      expect(t.prompts(), `try ${n + 1}`).toHaveLength(n + 2);
    }
  });

  it("lets new wakes join the wait, and serves them with the try", async () => {
    const t = triesInstall();
    await t.say("which tasks are open?");
    await t.fail(NO_CONNECTION);
    await t.wake("check the build");
    await t.wake("check the docs");
    await t.awake(MIN);
    expect(t.prompts()).toHaveLength(1);
    await t.awake(MIN);
    expect(t.prompts()).toHaveLength(2);
    expect(t.prompts()[1]).toContain("which tasks are open?");
    expect(t.prompts()[1]).toContain("check the build");
    expect(t.prompts()[1]).toContain("check the docs");
  });

  it("gives a message one try at once, and keeps the lane's own wait when that fails too", async () => {
    const t = triesInstall();
    await t.say("one");
    for (const wait of [1.5, 3, 5]) {
      await t.fail(NO_CONNECTION);
      await t.awake(wait * MIN);
    }
    expect(t.prompts()).toHaveLength(4);
    await t.fail(NO_CONNECTION);
    // Ten minutes to the next try: the message does not wait them out, nor start them over.
    await t.awake(5 * MIN);
    await t.say("two");
    expect(t.prompts()).toHaveLength(5);
    await t.fail(NO_CONNECTION);
    await t.awake(4.5 * MIN);
    expect(t.prompts()).toHaveLength(5);
    await t.awake(MIN);
    expect(t.prompts()).toHaveLength(6);
  });

  it("counts no time asleep, and tries after one awake minute", async () => {
    const t = triesInstall();
    await t.say("one");
    for (const wait of [1.5, 3, 5]) {
      await t.fail(NO_CONNECTION);
      await t.awake(wait * MIN);
    }
    await t.fail(NO_CONNECTION);
    await t.awake(2 * MIN);
    await t.sleep(8 * 60 * MIN);
    await t.awake(7.5 * MIN);
    expect(t.prompts()).toHaveLength(4);
    await t.awake(MIN);
    expect(t.prompts()).toHaveLength(5);

    await t.fail(NO_CONNECTION);
    await t.awake(14.5 * MIN);
    await t.sleep(60 * MIN);
    expect(t.prompts()).toHaveLength(5);
    await t.awake(MIN / 2);
    expect(t.prompts()).toHaveLength(5);
    await t.awake(MIN / 2);
    expect(t.prompts()).toHaveLength(6);
  });

  it("checks the connection only while it waits, and tries once the check passes again", async () => {
    const t = triesInstall();
    await t.awake(3 * MIN);
    expect(t.computer.checks).toBe(0);
    await t.say("one");
    for (const wait of [1.5, 3, 5]) {
      await t.fail(NO_CONNECTION);
      await t.awake(wait * MIN);
    }
    const before = t.computer.checks;
    t.computer.offline = true;
    await t.fail(NO_CONNECTION);
    await t.awake(3 * MIN);
    expect(t.computer.checks).toBeGreaterThan(before);
    // With nothing to reach, a message waits too, and goes with the next try.
    await t.say("two");
    expect(t.prompts()).toHaveLength(4);
    t.computer.offline = false;
    await t.awake(MIN);
    expect(t.prompts()).toHaveLength(5);
    expect(t.prompts()[4]).toContain("two");
    await t.answer();
    const after = t.computer.checks;
    await t.awake(3 * MIN);
    expect(t.computer.checks).toBe(after);
  });

  it("brings no try forward sooner than 90 seconds, nor for a check that never failed", async () => {
    const t = triesInstall({ offline: true });
    await t.say("one");
    await t.fail(NO_CONNECTION);
    await t.awake(1.5 * MIN);
    await t.fail(NO_CONNECTION);
    await t.awake(MIN / 2);
    t.computer.offline = false;
    await t.awake(MIN / 2);
    expect(t.prompts()).toHaveLength(2);
    await t.awake(MIN / 2);
    expect(t.prompts()).toHaveLength(3);

    // Reached all along, as with a busy provider: the whole backoff passes.
    await t.fail("upstream 529 overloaded");
    await t.awake(4.5 * MIN);
    expect(t.prompts()).toHaveLength(3);
    await t.awake(MIN / 2);
    expect(t.prompts()).toHaveLength(4);
  });

  it("says a request limit cut the turn, in the words the next turn opens with", async () => {
    const t = triesInstall();
    await t.say("one");
    await t.cut("silent", REQUEST_LIMIT);
    await t.awake(2 * MIN);
    expect(t.prompts()[1]).toContain("the captain did not stop it");
    await tick();
  });
});
