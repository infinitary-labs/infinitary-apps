import type { CrewMemoryEvent } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import { expect, test } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { CrewMemoryNotices } from "../placed/crewMemoryNotices";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

// #2950: the hour is spent by a wake on the task's lane, never by an
// attempt the lane refused, so a slowed task that could not hear is told the next time it can.
test("spends a slowed task's hour only with a wake its lane recorded", async () => {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Run the test suite",
    intent: intentOf("Run the test suite on the lab VM"),
  });
  await tick();
  // The host opens no conversation for a notice, so a task without one refuses it.
  seedTask(h.tasks, { id: "0d0e0f10", title: "Closed conversation", status: "running" });
  const tried: string[] = [];
  const notices = new CrewMemoryNotices({
    open: () => true,
    lane: h.inbox,
    activity: () => {},
    steer: (id, wake) => {
      tried.push(id);
      h.supervisor.steer.programEvent(id, wake);
    },
  });
  let sequence = 0;
  const slowed = (id: string) => {
    sequence += 1;
    const event: CrewMemoryEvent = {
      id: `mfz3k1-${sequence}`,
      taskId: id,
      kind: "held",
      memoryBytes: 1_279_081_267,
      ceilingBytes: 1_421_201_408,
      agoMs: 0,
    };
    // The notices read only a computer's id, label and crew events, all given here.
    notices.observe({
      computers: [
        {
          computerId: "lab-vm",
          label: "Lab VM",
          load: {
            status: "fresh",
            runs: [],
            crew: { ceilingBytes: event.ceilingBytes, events: [event] },
          },
        },
      ],
    } as unknown as ComputerResourcesView);
  };
  for (const id of ["0d0e0f10", taskId, "0d0e0f10", taskId]) slowed(id);
  await tick();
  expect(tried).toEqual(["0d0e0f10", taskId, "0d0e0f10"]);
  expect(h.inbox.wokenNames("0d0e0f10", "crew-memory-slowed:")).toEqual([]);
  expect(h.inbox.wokenNames(taskId, "crew-memory-slowed:")).toHaveLength(1);
});
