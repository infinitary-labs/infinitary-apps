/**
 * A program over the crew harness, as `CrewPrograms` runs one (docs/programs.md): a project in
 * a scratch git folder, the program filed on it with its script run in a real child process, and
 * a stand-in crewmate for each of its first four parts.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { forkChildProcess } from "@core/sql/forkChildProcess";
import { onTestFinished, vi } from "vitest";
import { type FakeCrewmate, fakeCrewmate, intentOf, type SetupExtras, setup } from "./crewHarness";
import { closedCopiesParked } from "./crewHarnessGit";
import { scratchDir } from "./scratchDirs";

export const PROGRAM_WAIT = { timeout: 20_000, interval: 25 };

export const programProcess = forkChildProcess(
  fileURLToPath(new URL("../../src/core/program/programProcess.ts", import.meta.url)),
);

export function gitIn(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
    { encoding: "utf8" },
  ).trim();
}

export async function programHarness(
  script: string,
  bound: number,
  options: {
    startPolicy?: "when-ready" | "on-request";
    spawns?: { count: number };
    premium?: boolean;
    extras?: SetupExtras;
    /** Where the project lives, so its parts run on Automatic. */
    remote?: string;
    /** The model each part's stand-in session reports it runs on. */
    model?: { provider: string; id: string };
    /** The model the captain named for the task whose crewmate starts the program. */
    captainModel?: string;
    /** Files the project's default branch starts with, committed before it is adopted. */
    files?: Record<string, string>;
  } = {},
) {
  const crewmate = () => fakeCrewmate(options.model ? { model: options.model } : {});
  const sessions = [crewmate(), crewmate(), crewmate(), crewmate()];
  const counted = options.spawns;
  // The harness parks what each close left once a case ends. Registered before it, this check
  // runs after that wait, since Vitest runs these last in, first out.
  if (options.extras?.realWorkspace) onTestFinished(() => closedCopiesParked(harness));
  const harness: ReturnType<typeof setup> = setup(sessions[0] as FakeCrewmate, {
    ...options.extras,
    crewmates: sessions.slice(1),
    programProcess: counted
      ? {
          spawn: () => {
            counted.count += 1;
            return programProcess.spawn();
          },
        }
      : programProcess,
  });
  const dir = scratchDir("infinitary-program-");
  execFileSync("git", ["-C", dir, "init", "--initial-branch=main"]);
  if (options.remote) execFileSync("git", ["-C", dir, "remote", "add", "origin", options.remote]);
  if (options.files) {
    for (const [file, text] of Object.entries(options.files)) writeFileSync(join(dir, file), text);
    gitIn(dir, "add", ".");
    gitIn(dir, "commit", "-m", "chore: the project as it starts");
  }
  const { repo } = await harness.repos.setup({ kind: "adopt", path: dir, name: "meterlab" });
  const starter = options.captainModel
    ? harness.supervisor.intake.plan({
        title: "Audit the meter",
        intent: intentOf("Audit the meter; this should be done by a meter-9 crewmate."),
        repoId: repo.id,
        startPolicy: "on-request",
        shape: { override_model_id: options.captainModel },
      })
    : undefined;
  const program = harness.supervisor.intake.plan(
    {
      title: "Cap the meter's rendered results",
      intent: intentOf("Cap what the meter renders."),
      repoId: repo.id,
      startPolicy: options.startPolicy ?? "when-ready",
      shape: { program: { script, bound }, ...(options.premium ? { premium_ask: true } : {}) },
    },
    // Found on the starter's task as start_program links it.
    (filed) => {
      if (starter) harness.tasks.graph.link(filed.id, starter.id, "discovered-from", "crewmate");
    },
  );
  harness.supervisor.intake.graphChanged();
  // Parts that start side by side open their sessions in either order.
  const seatOf = (taskId: string | undefined) =>
    harness.sessionSpecs.findIndex((spec) => spec.owner === taskId);
  const part = (call: number) =>
    vi.waitFor(() => {
      const found = harness.tasks.graph
        .children(program.id)
        .find((child) => child.shape?.program_part?.call === call);
      if (found?.status !== "active" || !sessions[seatOf(found.id)]?.promptCalls.length)
        throw new Error(`part ${call} has not started`);
      return found;
    }, PROGRAM_WAIT);
  const report = async (call: number, text: string, result?: Record<string, unknown>) => {
    const found = await part(call);
    const seat = seatOf(found.id);
    await harness.specs[seat]?.onReport?.(text, undefined, result ? { result } : undefined);
    sessions[seat]?.emit({ type: "turn_end", taskId: found.id });
    sessions[seat]?.finishPrompt();
    return found;
  };
  return { ...harness, open: harness.sessions.open, sessions, program, part, report, dir };
}
