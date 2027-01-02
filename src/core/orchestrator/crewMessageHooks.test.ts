/**
 * Issue #3579's first part, as the maintainers' review of it asks: a
 * message still waiting on its `UserPromptSubmit` hooks is never lost to
 * the turn's end, and a stop during those hooks stays a stop. Here through
 * the crew's own turn, steer and stop paths, which every runtime on this
 * computer shares; each hook is a real shell command.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import { describe, expect, it, vi } from "vitest";
import { type FakeCrewmate, fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { actionKey } from "../policy/actionOrder";

const GOAL = "Make the press meter count every press.";
const WORDS = "The meter skips a press now and then; make it count every one.";
const STEER = "Count the long presses too.";

/**
 * A hook that keeps each input it reads and prints `Memory: ok`. The first
 * input that holds `holds` waits on a pipe nothing writes to, so it runs
 * until something ends it.
 */
function holding(dir: string, holds: string): HookRun {
  const pipe = join(dir, "gate");
  execFileSync("mkfifo", [pipe]);
  return {
    id: "recall",
    name: "Claude Code user settings: recall",
    event: "UserPromptSubmit",
    matcher: "",
    timeout: 60,
    parts: [
      `input=$(cat); printf '%s\\n' "$input" >> ${join(dir, "inputs.jsonl")}; case "$input" in *"${holds}"*) if [ ! -e ${join(dir, "held")} ]; then : > ${join(dir, "held")}; cat ${pipe} > /dev/null; fi;; esac; echo "Memory: ok"`,
    ],
    files: [],
  };
}

/** The prompts the hook read, in order. */
const promptsRead = (dir: string) =>
  existsSync(join(dir, "inputs.jsonl"))
    ? readFileSync(join(dir, "inputs.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { prompt: string }).prompt)
    : [];

async function commissioned(crewmate: FakeCrewmate, runs: HookRun[]) {
  const open = async (spec: { cwd: string }) => {
    mkdirSync(spec.cwd, { recursive: true });
    return crewmate;
  };
  const h = setup(crewmate, {
    hooks: { runsFor: () => runs, copies: () => scratchDir("crew-hook-copies-") },
    actionGate: async (
      _task: string,
      _machine: string,
      action: GateAction,
    ): Promise<GateVerdict> => ({
      run: true,
      step: "hook",
      key: actionKey(action),
    }),
    open,
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Fix the meter",
    intent: { goal: GOAL, userWords: WORDS },
  });
  return { h, taskId };
}

describe("a crewmate's message waiting on its hooks", () => {
  it("goes back to the lane when the turn ends first, and the next turn carries it once", async () => {
    const dir = scratchDir("crew-message-hooks-");
    const crewmate = fakeCrewmate();
    const { h, taskId } = await commissioned(crewmate, [holding(dir, STEER)]);
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    crewmate.emit({ type: "request_started" });

    const steering = h.supervisor.steer.steerCrewmate(taskId, STEER);
    await vi.waitFor(() =>
      expect(promptsRead(dir).some((read) => read.includes(STEER))).toBe(true),
    );
    // The turn ends while the steer's hook still runs.
    crewmate.finishPrompt();
    await steering;

    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2));
    const next = crewmate.promptCalls[1] ?? "";
    expect(next.startsWith("A hook added: Memory: ok")).toBe(true);
    expect(next.split(STEER)).toHaveLength(2);
    // Taken back before its hook answered, it never reaches the session as a steer.
    expect(crewmate.steer).not.toHaveBeenCalled();
  });

  it("stays on the lane after a stop, and no turn starts until someone sends something", async () => {
    const dir = scratchDir("crew-message-hooks-");
    const crewmate = fakeCrewmate();
    const { h, taskId } = await commissioned(crewmate, [holding(dir, GOAL)]);
    await vi.waitFor(() => expect(promptsRead(dir)).toHaveLength(1));

    // Stop while the brief's hook still runs: the brief never reached the session.
    await h.supervisor.sessions.interruptCrewmate(taskId, "interrupt");
    await vi.waitFor(() => expect(h.supervisor.facts.stopped(taskId)).toBe(true));
    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    expect(crewmate.promptCalls).toHaveLength(0);

    await h.supervisor.steer.steerCrewmate(taskId, STEER);
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    const sent = crewmate.promptCalls[0] ?? "";
    expect(sent).toContain(GOAL);
    expect(sent.split(STEER)).toHaveLength(2);
  });
});
