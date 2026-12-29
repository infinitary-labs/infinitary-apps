import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookRun } from "@shared/hooks";
import { describe, expect, it, vi } from "vitest";
import { channelFixture } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { model, placed, sessionHostHooks, TASK } from "../../../tests/helpers/sessionHostWorld";
import { checkBeforeFinish, waitForFinishHooks } from "../hooks/finishHooks";
import { JobManager } from "../jobs/jobManager";
import { REPORT_TOOL } from "../pi/crewmateTaskTools";
import { type BoundTool, bindTools } from "../session/tools";
import type { TaskShell } from "./channel";

/**
 * Issue #2112's approved plan, "The check before done", with a check slower
 * than its shell waits, such as a whole test suite: the crewmate reads the
 * refusal in the turn that took the step, a step let through leaves in that
 * turn, and "a blocker report always passes", while the check still runs
 * too. Through the real launcher, channel, command process and shell limit.
 */

const { openChannel } = channelFixture(bundleAxiProcess);
sessionHostHooks();

/** A check that runs until `end` says how it ends: a refusal's words, or none to pass. */
function slowCheck() {
  const dir = scratchDir("inf-slow-stop-hook-");
  const at = (name: string) => join(dir, name);
  const hook: HookRun = {
    id: "user-stop",
    name: "tests before done",
    event: "Stop",
    matcher: "",
    timeout: 600,
    parts: [
      `cat >> '${at("inputs")}'; echo >> '${at("inputs")}'; echo $$ > '${at("pid")}'; ` +
        `while [ ! -e '${at("end")}' ]; do sleep 0.05; done; ` +
        `words=$(cat '${at("end")}'); rm '${at("end")}'; [ -z "$words" ] && exit 0; ` +
        `echo "$words" >&2; exit 2`,
    ],
    files: [],
  };
  const inputs = () =>
    existsSync(at("inputs"))
      ? readFileSync(at("inputs"), "utf8")
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line) as { stop_hook_active: boolean })
      : [];
  return {
    hook,
    inputs,
    end: (words: string) => writeFileSync(at("end"), words),
    pid: () => Number(readFileSync(at("pid"), "utf8")),
    started: (times: number) =>
      vi.waitFor(() => expect(inputs()).toHaveLength(times), { timeout: 20_000 }),
  };
}

/** A crewmate's shell here, whose report tool runs `hook` first. */
async function homeShell(hook: HookRun) {
  const jobs = new JobManager({ onExit: () => {} });
  const channel = await openChannel(undefined, (shell, held) => jobs.answering(shell, held));
  const sent: string[] = [];
  const hooks = { runs: () => [hook], context: { copies: "", owner: "task-a" } };
  const tools = waitForFinishHooks(
    bindTools(
      [REPORT_TOOL],
      checkBeforeFinish(
        {
          onReport: (text) => {
            sent.push(text);
            return "Reported.";
          },
        },
        { hooks, cwd: scratchDir("inf-finish-work-"), backend: "pi" },
      ),
    ),
    hooks,
  );
  return { jobs, sent, shell: channel.grantAppTools("task-a", tools) };
}

/** The same on a computer that runs work, whose conversation the home's prompt gave `hook`. */
async function otherShell(hook: HookRun) {
  const jobs = new JobManager({ onExit: () => {} });
  const channel = await openChannel(undefined, (shell, held) => jobs.answering(shell, held));
  let shell: TaskShell | undefined;
  const at = await placed({
    homeChanges: ["personal-hooks"],
    commands: {
      grant: () => ({ shell: { env: {}, path: [] } }),
      grantAppTools: (task, tools: readonly BoundTool[]) => {
        shell = channel.grantAppTools(task, tools);
        return shell;
      },
      close: () => {},
    },
  });
  await at.open();
  model([{ text: "On it." }]);
  await at.order("inf:session:prompt", [
    { orderId: "rows:1", task: TASK, text: "Make the footer blue.", hooks: [hook] },
  ]);
  await at.ended(1);
  if (!shell) throw new Error("no shell granted");
  return {
    jobs,
    shell,
    get sent(): string[] {
      return at.home.effects
        .filter(({ channel: asked }) => asked === "inf:work:report")
        .map(({ request }) => (request as { text: string }).text);
    },
  };
}

const CAP_MS = 1_500;
const PAST_EVERY_LIMIT_MS = 5 * 60_000;

function run(at: { jobs: JobManager; shell: TaskShell }, args: string, signal?: AbortSignal) {
  return at.jobs.run({
    ownerId: "task-a",
    command: `infinitary-task-axi report ${args}`,
    cwd: "/tmp",
    capMs: CAP_MS,
    shell: at.shell,
    ...(signal ? { turnStopped: signal } : {}),
  });
}

describe.each([
  ["on the home's computer", homeShell],
  ["on another computer", otherShell],
])("a Stop hook slower than its shell's limit, %s", (_where, open) => {
  it("answers the command that took the step, refusing or passing, and lets a blocker by meanwhile", async () => {
    const check = slowCheck();
    const at = await open(check.hook);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const refused = run(at, "--text 'The footer is blue.'");
    await vi.waitFor(() => expect(check.inputs()).toHaveLength(1), { timeout: 20_000 });
    await vi.advanceTimersByTimeAsync(PAST_EVERY_LIMIT_MS);
    vi.useRealTimers();

    const blocker = await run(
      at,
      "--text 'The tests need a database.' --check-back-minutes 20 --check-back-waiting-for 'the database'",
    );
    expect(blocker).toMatchObject({ kind: "done", exitCode: 0 });
    expect(at.sent).toEqual(["The tests need a database."]);

    check.end("3 tests fail in cart.test.ts");
    const words = await refused;
    expect(words).toMatchObject({ kind: "done", exitCode: 1 });
    expect(words.kind === "done" && words.output).toContain("3 tests fail in cart.test.ts");
    expect(at.sent).toHaveLength(1);

    const passed = run(at, "--text 'The footer is blue.'");
    await check.started(2);
    expect(check.inputs()[1]).toMatchObject({ stop_hook_active: true });
    expect(at.sent).toHaveLength(1);
    check.end("");
    expect(await passed).toMatchObject({ kind: "done", exitCode: 0 });
    expect(at.sent).toEqual(["The tests need a database.", "The footer is blue."]);
  });

  it("ends with the turn that took the step, sends nothing and says so once", async () => {
    const check = slowCheck();
    const at = await open(check.hook);
    const turn = new AbortController();
    const stopped = run(at, "--text 'The footer is blue.'", turn.signal);
    await check.started(1);
    const hookPid = check.pid();
    turn.abort();
    expect(await stopped).toMatchObject({ kind: "done" });
    await vi.waitFor(() => expect(() => process.kill(hookPid, 0)).toThrow(), { timeout: 10_000 });
    expect(at.sent).toEqual([]);

    const told = await run(at, "--text 'The footer is blue.'");
    expect(told).toMatchObject({ kind: "done", exitCode: 1 });
    expect(told.kind === "done" && told.output).toContain("up to 600 seconds");
    expect(check.inputs()).toHaveLength(1);

    const again = run(at, "--text 'The footer is blue.'");
    await check.started(2);
    // A stopped check refused nothing.
    expect(check.inputs()[1]).toMatchObject({ stop_hook_active: false });
    check.end("");
    expect(await again).toMatchObject({ kind: "done", exitCode: 0 });
    expect(at.sent).toEqual(["The footer is blue."]);
  });
});
