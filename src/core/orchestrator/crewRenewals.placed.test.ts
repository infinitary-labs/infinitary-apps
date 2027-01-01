/**
 * A crewmate on a computer that runs work asks for a fresh conversation
 * (issue #547): that computer has no safe stop, so the
 * renewal waits for the turn's own end, and a message sent meanwhile waits
 * with it.
 */
import { expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { THERE, workComputerCrew } from "../../../tests/helpers/workComputerCrew";

fakeCrewTimersEachTest();

const TASK = "t-logs";
const HANDOFF = "## Next action\nRun the second log folder through the parser.";

it("renews at the turn's own end on a computer that runs work", async () => {
  const prompts: string[] = [];
  const orders: string[] = [];
  let turn = 0;
  const world = workComputerCrew({
    tasks: [{ id: TASK, title: "Read the big logs", outcome: "The logs are read." }],
    answer: (channel) => {
      orders.push(channel);
      // That computer answers a prompt once its turn has started; its end is an event.
      if (channel === "inf:session:prompt") return Promise.resolve({ turn: ++turn });
      if (channel === "inf:working-copy:status")
        return Promise.resolve({
          present: true,
          dirty: false,
          unlandedCommits: 0,
          checkedOut: { head: "a".repeat(40), branch: "read-the-big-logs" },
        });
      // The turn's end brings the conversation's record home before the app acts on it.
      if (channel === "inf:session:copy") return Promise.resolve({ files: [], more: false });
      if (channel === "inf:session:detach") return Promise.resolve({});
      return undefined;
    },
    heard: (what, _task, text) => {
      if (what === "prompt") prompts.push(text ?? "");
    },
  });
  const { supervisor, placed } = world;
  world.contact("in-reach");
  await placed.settled();
  await supervisor.adoptPlaced(TASK);
  await supervisor.steer.steerCrewmate(TASK, "Read every log part.");
  await vi.waitFor(() => expect(prompts).toHaveLength(1));

  const answered = await placed.answer(THERE, "inf:work:renew", {
    task: TASK,
    callId: "renew-1",
    input: { handoff: HANDOFF, tree: "clean" },
  });
  expect(JSON.stringify(answered)).toContain("Accepted");
  expect(await supervisor.steer.steerCrewmate(TASK, "Check the third folder too.")).toBe(
    "queued-next-turn",
  );
  await tick();
  expect(orders).not.toContain("inf:session:steer");
  expect(prompts).toHaveLength(1);

  // Not awaited: the home answers once it has taken the events, which may wait on the reopen.
  const ended = placed.answer(THERE, "inf:work:events", {
    task: TASK,
    events: [
      {
        seq: 1,
        at: Date.now(),
        event: { type: "turn_ended", turn: 1, outcome: "done", undelivered: [] },
      },
    ],
  });
  void ended.catch(() => {});

  await vi.waitFor(() => expect(prompts).toHaveLength(2), { timeout: 20_000 });
  expect(prompts[1]).toContain(HANDOFF);
  expect(prompts[1]).toContain("Check the third folder too.");

  // Neither ask names a commit, as from a copy where none was made; its changed tree is something
  // new, so only the commit limit refuses the second.
  const again = await placed.answer(THERE, "inf:work:renew", {
    task: TASK,
    callId: "renew-2",
    input: { handoff: "## Next action\nRun the third folder.", tree: "edited" },
  });
  expect(JSON.stringify(again)).toContain("no new commit");
  await world.dispose();
});
