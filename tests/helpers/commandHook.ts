import { vi } from "vitest";
import * as hookRunner from "../../src/core/hooks/hookRunner";
import { renderWake } from "../../src/core/orchestrator/wakes";
import { FIRSTMATE_RECIPIENT } from "../../src/core/storage/inboxStore";
import { fakeCrewmate, reboot, type setup, tick } from "./crewHarness";

/** The next hook never answers: the app quits while it runs. */
export function quitDuringHook() {
  return vi.spyOn(hookRunner, "runHook").mockReturnValueOnce(new Promise(() => {}));
}

/** The app's next launch over the same record, what it queued for the first mate and its quit notices. */
export async function relaunch(last: ReturnType<typeof setup>) {
  const { inbox } = last;
  const hooks = commandHook(() => "exit 0");
  const supervisor = reboot(last, async () => fakeCrewmate(), { hooks });
  supervisor.setFirstmateHooks({
    notifyOp: (wake, origin, ref) => void inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
    retryConverse: () => {},
  });
  await tick();
  const rows = inbox.allFor(FIRSTMATE_RECIPIENT);
  inbox.ack(rows.map((row) => row.id));
  const notices = rows.map((row) => renderWake(row)).filter((line) => line.includes("app quit"));
  return { supervisor, notices, wakes: rows };
}

export function commandHook(command: () => string) {
  const closeRuns = vi.fn(() => [
    {
      id: "tracker",
      name: "tracker",
      event: "TaskCompleted" as const,
      matcher: "",
      parts: [command()],
      files: [],
      timeout: 5,
    },
  ]);
  return { closeRuns, runsFor: () => [], copies: () => "." };
}
