/**
 * A crewmate asks for a fresh conversation in the same task that starts from
 * the handoff it wrote (issue #547, "Option to continue in a fresh
 * conversation instead of summarizing"). Each case drives a real
 * CrewSupervisor through the crew harness (tests/helpers/crewHarness.ts).
 */
import { dirname } from "node:path";
import type { RenewalAsk } from "@shared/workTools";
import { expect, it, vi } from "vitest";
import {
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  readPrompt,
  reboot,
  type SetupExtras,
  setup,
  syncCardId,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { SessionSpec } from "../session/session";
import { FIRSTMATE_RECIPIENT, FROM_FIRSTMATE, InboxStore } from "../storage/inboxStore";
import { taskStopsCommand } from "../tasks/taskStops";
import { TIMELINE_CAP } from "../tasks/timelineCompaction";
import { RENEWAL_LIMIT } from "./crewRenewals";
import { PROVIDER_FAILED_RETRY_LINE } from "./wakes";

fakeCrewTimersEachTest();

const HANDOFF = "## Next action\nRun the second log folder through the parser.";

/** The "renewals stopped" wakes that reach the first mate's inbox, of all the host told. */
function stoppedWakes(env: Awaited<ReturnType<typeof started>>) {
  return env.opWakes.filter(
    ({ wake, origin, ref }) =>
      wake.facts.kind === "renewals-stopped" &&
      env.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref) !== null,
  );
}

function conversation(id: string): FakeCrewmate {
  return fakeCrewmate({
    sessionId: id,
    resume: { backend: "pi", sessionFile: `/tmp/${id}.jsonl` },
  });
}

async function started(constraint?: "read-only", extras: SetupExtras = {}) {
  const first = conversation("s1");
  const fresh = conversation("s2");
  const env = setup(first, { ...extras, crewmates: [fresh] });
  const { taskId } = await env.supervisor.intake.commission({
    title: "Read the big logs",
    intent: {
      ...intentOf("read every log part and report"),
      ...(constraint ? { constraints: [{ kind: constraint }] } : {}),
    },
  });
  await vi.waitFor(() => expect(first.promptCalls).toHaveLength(1));
  const ask = (handoff: string, copy: Partial<RenewalAsk> = {}) =>
    env.specs[0]!.onRenewConversation!({ handoff, ...copy });
  return { ...env, first, fresh, taskId, ask };
}

it("opens one fresh conversation from the handoff once the turn ends", async () => {
  const { first, fresh, taskId, ask, sessionSpecs, tasks, ops } = await started();
  const stop = vi.fn(async () => "stopped" as const);
  first.stopSafely = stop;
  const abort = vi.spyOn(first, "abort");

  expect(await ask(HANDOFF)).toContain("Accepted");
  expect(await ask(HANDOFF)).toContain("already waits");
  expect(stop).toHaveBeenCalledTimes(1);
  expect(abort).not.toHaveBeenCalled();
  // Nothing is let go while the turn still runs.
  expect(sessionSpecs).toHaveLength(1);
  await endTurn(first, taskId, "handing off");

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  const opened = sessionSpecs[1]?.shape;
  expect(opened?.turns === "rolling" && opened.record.resume).toBeUndefined();
  expect(first.dispose).toHaveBeenCalled();
  const told = fresh.promptCalls[0] ?? "";
  expect(told.split(HANDOFF)).toHaveLength(2);
  expect(told.split("Goal: read every log part and report")).toHaveLength(2);
  expect(told).toContain("it grants no consent");
  expect(told.indexOf(HANDOFF)).toBeLessThan(told.indexOf("Goal: read every log part"));
  // The words that closed the old conversation are no report.
  expect(tasks.timeline(taskId).filter((event) => event.kind === "report")).toHaveLength(0);
  expect(ops.join("\n")).not.toContain("handing off");
  expect(tasks.timeline(taskId).filter((event) => event.data?.renewal)).toHaveLength(1);
});

it("waits for the turn's own end where the session cannot stop safely", async () => {
  const { first, fresh, taskId, ask, sessionSpecs } = await started();
  const abort = vi.spyOn(first, "abort");

  expect(await ask(HANDOFF)).toContain("Accepted");
  expect(abort).not.toHaveBeenCalled();
  expect(sessionSpecs).toHaveLength(1);
  await endTurn(first, taskId);

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
});

it("refuses while the client runs a background command, and names it", async () => {
  const { first, taskId, ask } = await started();
  first.emit({
    type: "background_work_changed",
    count: 1,
    tasks: [{ id: "b1", description: "pnpm test --watch" }],
  });
  await tick();

  expect(await ask(HANDOFF)).toContain("pnpm test --watch");
});

it("refuses past the limit and tells the first mate once", async () => {
  const env = await started();
  const { taskId, ask, tasks } = env;
  for (let i = 0; i < RENEWAL_LIMIT; i++)
    tasks.note(taskId, "renewed", {
      news: false,
      data: { renewal: { handoff: `${i}`, plan: "[]", committed: true } },
    });

  expect(await ask(HANDOFF)).toContain("the most one may");
  expect(await ask(HANDOFF)).toContain("the most one may");
  expect(stoppedWakes(env)).toHaveLength(1);
});

it("refuses the same handoff again, and a new one with nothing new done", async () => {
  const { first, fresh, taskId, ask, specs } = await started();
  await ask(HANDOFF);
  await endTurn(first, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  const next = (handoff: string) => specs[1]!.onRenewConversation!({ handoff });

  expect(await next(HANDOFF)).toContain("same as the last one");
  expect(await next("## Next action\nSomething else.")).toContain("nothing new");
});

// Intent (issue #547): a renewal is refused where nothing moved,
// and a long history folded between two asks is no move.
it("counts no plan move when folding only changed when a step was noted", async () => {
  const { first, fresh, taskId, ask, specs, tasks } = await started();
  const plan = [{ label: "Read the parts", short: "Read", state: "current" as const }];
  tasks.noteProgress(taskId, "Reading.", "crewmate", plan);
  await ask(HANDOFF);
  await endTurn(first, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  vi.setSystemTime(Date.now() + 60_000);
  tasks.noteProgress(taskId, "Still reading.", "crewmate", plan);
  for (let line = 0; line <= TIMELINE_CAP; line += 1) tasks.noteProgress(taskId, `Part ${line}.`);
  expect(tasks.timeline(taskId).some((event) => event.kind === "compacted")).toBe(true);

  const answer = await specs[1]!.onRenewConversation!({ handoff: "## Next action\nElse." });
  expect(answer).toContain("nothing new");
});

const COUNTED = "a".repeat(40);

/** A renewal the record already holds, from a conversation that committed nothing. */
function renewedWithoutCommit(tasks: Awaited<ReturnType<typeof started>>["tasks"], id: string) {
  tasks.note(id, "renewed", {
    news: false,
    data: { renewal: { commit: COUNTED, handoff: "x", plan: '["old"]', committed: false } },
  });
}

it("stops after two conversations with no new commit and tells the first mate once", async () => {
  const env = await started();
  const { taskId, ask, tasks } = env;
  renewedWithoutCommit(tasks, taskId);

  // The commit the last fresh conversation already counted is no new one.
  expect(await ask(HANDOFF, { tree: "t1" })).toContain("no new commit");
  expect(await ask(HANDOFF, { tree: "t1", commit: COUNTED })).toContain("no new commit");
  expect(stoppedWakes(env)).toHaveLength(1);
  expect(await ask(HANDOFF, { tree: "t1", commit: "b".repeat(40) })).toContain("Accepted");
});

it("holds no conversation to a commit where there is no repository to read", async () => {
  const { taskId, ask, tasks } = await started();
  renewedWithoutCommit(tasks, taskId);

  expect(await ask(HANDOFF)).toContain("Accepted");
});

// Intent (docs/inbox.md, a crewmate's fresh conversation): nothing is steered
// into the turn an accepted ask waits on, a fold's recovery line included.
it("steers no fold recovery into the conversation that asked to be replaced", async () => {
  const { first, taskId, ask } = await started();
  await ask(HANDOFF);
  first.emit({ type: "context_compacted", turn: "goes-on" });
  await tick();

  expect(first.steer).not.toHaveBeenCalled();
  await endTurn(first, taskId);
});

it("expects no commit of a task that delivers an answer", async () => {
  const { taskId, ask, tasks } = await started("read-only");
  renewedWithoutCommit(tasks, taskId);

  expect(await ask(HANDOFF, { tree: "t1" })).toContain("Accepted");
});

it("refuses while the task switches effort", async () => {
  const { supervisor, taskId, ask, tasks } = await started();
  const before = tasks.get(taskId)?.shape?.override_reasoning;
  tasks.updateFields(taskId, { reasoning: "low" }, "firstmate");
  supervisor.moves.efforts.asked(taskId, "firstmate", before, undefined);

  expect(await ask(HANDOFF)).toContain("switching model or account");
});

// Intent for the cases below (issue #547): the waiting
// messages reach the conversation that goes on, and what the task holds,
// its card, registered stops and background programs, survives.

it("keeps a message sent while an ask waits for the fresh conversation", async () => {
  const { supervisor, first, fresh, taskId, ask } = await started();
  await ask(HANDOFF);

  expect(await supervisor.steer.steerCrewmate(taskId, "Check the third folder too.")).toBe(
    "queued-next-turn",
  );
  await supervisor.watch.sweepTaskLane(taskId, Date.now() + 60_000);
  expect(first.steer).not.toHaveBeenCalled();
  await endTurn(first, taskId);

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  expect(fresh.promptCalls[0]).toContain("Check the third folder too.");
});

it("drops the ask with an interrupted turn, keeping its report and the words sent meanwhile", async () => {
  const { supervisor, first, taskId, ask, sessionSpecs, specs, tasks } = await started();
  await ask(HANDOFF);
  await supervisor.steer.interruptFromCrewmateTab(taskId);
  await supervisor.steer.steerCrewmate(taskId, "Go on.");
  await specs[0]!.onReport!("Two of five parts are read.", undefined, undefined);
  await endTurn(first, taskId, "stopped");

  await vi.waitFor(() => expect(first.promptCalls).toHaveLength(2));
  await endTurn(first, taskId, "The logs are read.");
  await tick();

  expect(first.promptCalls.join().split("Go on.")).toHaveLength(2);
  const reports = tasks.timeline(taskId).filter((event) => event.kind === "report");
  expect(reports.map((event) => event.text).join()).toContain("Two of five parts are read.");
  expect(sessionSpecs).toHaveLength(1);
});

// Intent (issue #547): an ask serves the turn that made it, and
// no other.
it("refuses an ask whose call was already cancelled", async () => {
  const { specs, sessionSpecs } = await started();
  const asked = specs[0]!.onRenewConversation!({ handoff: HANDOFF }, AbortSignal.abort());

  expect(await asked).toContain("the turn that asked has ended or was stopped");
  expect(sessionSpecs).toHaveLength(1);
});

// Intent (issue #547): the handoff reaches the fresh
// conversation even when the app quits after it opened and before its first turn.
it("serves the handoff to the opened conversation after a quit before its first turn", async () => {
  const env = await started();
  const { first, taskId, ask, tasks } = env;
  const carryOn = vi.spyOn(env.supervisor.turns, "carryOn").mockImplementationOnce(() => {});
  await ask(HANDOFF);
  await endTurn(first, taskId);
  await vi.waitFor(() => expect(carryOn).toHaveBeenCalled());
  env.supervisor.disposeAll();

  const after = conversation("s2");
  const { paths, db, workspace } = env;
  const open = vi.fn(async (_spec: SessionSpec) => after);
  const restarted = reboot({ paths, db, workspace }, open);
  new InboxStore(db).holds.resetInFlight();
  await restarted.watch.sweepInbox(Date.now() + 60_000);

  await vi.waitFor(() => expect(after.promptCalls).toHaveLength(1));
  expect(after.promptCalls[0]).toContain(HANDOFF);
  const opened = open.mock.calls[0]?.[0].shape;
  expect(opened?.turns === "rolling" && opened.record.resume).toBeDefined();
  expect(tasks.timeline(taskId).filter((event) => event.data?.renewal)).toHaveLength(1);
});

// Intent (issue #547): a card reply is work that moved, however
// long the history since.
it("counts a card reply as movement after folding the history", async () => {
  const { first, fresh, taskId, ask, specs, tasks } = await started();
  await ask(HANDOFF);
  await endTurn(first, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  tasks.turns.recordReply(taskId, {
    cardId: "card-1",
    title: "Which course",
    text: "The second one.",
    actor: "crewmate",
  });
  vi.setSystemTime(Date.now() + 60_000);
  for (let line = 0; line <= TIMELINE_CAP; line += 1) tasks.noteProgress(taskId, `Part ${line}.`);
  expect(tasks.timeline(taskId).some((event) => event.kind === "compacted")).toBe(true);

  const answer = await specs[1]!.onRenewConversation!({ handoff: "## Next action\nElse." });
  expect(answer).toContain("Accepted");
});

it("asks no check-back of the conversation it replaces, and leaves the program running", async () => {
  const killJobs = vi.fn();
  const { supervisor, first, fresh, taskId, ask } = await started(undefined, {
    killJobs,
    hasRunningJobs: () => true,
    oldestRunningJob: () => ({ jobId: "j1", command: "pnpm watch", startedAt: Date.now() }),
  });
  await ask(HANDOFF);
  await supervisor.steer.steerCrewmate(taskId, "Keep the watcher up.");
  await endTurn(first, taskId);

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  expect(fresh.promptCalls[0]).toContain("Keep the watcher up.");
  expect(first.promptCalls).toHaveLength(1);
  expect(killJobs).not.toHaveBeenCalled();
});

it("keeps a registered stop and an open card's thread across the renewal", async () => {
  const { first, fresh, taskId, ask, specs, cardStore } = await started();
  const stops = taskStopsCommand(dirname(specs[0]!.evidenceDir!), Date.now);
  stops.add({ label: "preview server", command: "kill 4242" });
  const registered = stops.list();
  const cardId =
    syncCardId(
      specs[0]?.onCard?.({
        title: "Pick a course",
        body: "<p>Pick the course to take.</p>",
        actions: [
          { id: "hold", label: "Hold course" },
          { id: "change", label: "Plot new course", default: true },
        ],
      }),
    ) ?? "";
  await specs[0]?.onReply?.({ cardId, text: "The second course is shorter." });
  const before = cardStore.get(cardId);
  const thread = cardStore.threadStat(cardId);
  expect(thread).toBeDefined();
  await ask(HANDOFF);
  await endTurn(first, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));

  expect(stops.list()).toEqual(registered);
  expect(cardStore.threadStat(cardId)).toEqual(thread);
  // Only the mark of the turn that raised it clears.
  const { awaiting: _awaiting, ...kept } = before ?? {};
  expect(cardStore.get(cardId)).toMatchObject(kept);
});

it("opens the fresh conversation after a quit that came while it was opening", async () => {
  const env = await started();
  const { first, taskId, ask, sessions } = env;
  // The app quits before the new conversation ever opens.
  sessions.open.mockImplementationOnce(() => new Promise<never>(() => {}));
  await ask(HANDOFF);
  await endTurn(first, taskId);
  await vi.waitFor(() => expect(sessions.open).toHaveBeenCalledTimes(2));
  expect(env.tasks.timeline(taskId).filter((event) => event.data?.renewal)).toHaveLength(0);
  env.supervisor.disposeAll();

  const after = conversation("s2");
  // A record store opened again marks the running task interrupted, as boot does.
  const { paths, db, workspace } = env;
  const open = vi.fn(async (_spec: SessionSpec) => after);
  const restarted = reboot({ paths, db, workspace }, open);
  new InboxStore(db).holds.resetInFlight();
  await restarted.watch.sweepInbox(Date.now() + 60_000);

  await vi.waitFor(() => expect(after.promptCalls).toHaveLength(1));
  expect(after.promptCalls[0]).toContain(HANDOFF);
  const opened = open.mock.calls[0]?.[0].shape;
  expect(opened?.turns === "rolling" && opened.record.resume).toBeUndefined();
});

// Intent (issue #547): the fresh conversation goes on by itself
// when the provider fails its first turn, without repeating a handoff it read.
it.each([
  ["read", true],
  ["never read", false],
])("goes on after the provider fails a first turn whose handoff it %s", async (_, read) => {
  const { supervisor, first, fresh, taskId, ask, inbox } = await started();
  await ask(HANDOFF);
  await endTurn(first, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  if (read) readPrompt(fresh);
  fresh.emit({ type: "turn_failed", taskId, error: "Codex error: Please try again." });
  fresh.emit({ type: "turn_end", taskId });
  fresh.finishPrompt();
  await tick();

  // Longer than the honest retry's longest backoff, then the lane's sweep.
  await vi.advanceTimersByTimeAsync(16 * 60_000);
  await supervisor.watch.sweepInbox(Date.now());

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(2));
  const retry = fresh.promptCalls[1] ?? "";
  expect(retry.includes(HANDOFF)).toBe(!read);
  expect(retry.includes(PROVIDER_FAILED_RETRY_LINE)).toBe(read);
  await endTurn(fresh, taskId, "The logs are read.");
  expect(inbox.allFor(taskId)).toEqual([]);
});

// The rule for an answer task (docs/task-capture.md, "How a message ends"): a question
// its crewmate read holds the task while that crewmate still works on it.
it("keeps a question it read open while the fresh conversation works on it", async () => {
  const { first, fresh, taskId, ask, inbox } = await started();
  inbox.enqueue(taskId, "Does the second log use the same format?", undefined, FROM_FIRSTMATE);
  await endTurn(first, taskId, "First part read.");
  await vi.waitFor(() => expect(first.promptCalls).toHaveLength(2));
  await ask(HANDOFF);
  await endTurn(first, taskId, "handing off");
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  expect(inbox.readQuestions.of(taskId)).toHaveLength(1);

  await endTurn(fresh, taskId, "The second log uses the same format.");
  await vi.waitFor(() => expect(inbox.readQuestions.of(taskId)).toEqual([]));
});
