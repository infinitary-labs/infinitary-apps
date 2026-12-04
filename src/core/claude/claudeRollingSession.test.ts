import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { seatSpec } from "../../../tests/helpers/seatSession";
import type { SessionEvent } from "../session/session";
import type { ClaudeCallCost } from "./claudeCallUsage";
import { encodeClaudeProjectDir } from "./claudeTranscript";

afterEach(scriptedRecordsFlushed);

/**
 * Intent: the accepted turn refactor keeps a stop asked during attachment
 * (the startup-stop defect). These are the real client's running, replay,
 * result and idle messages, through the session factory's scripted seam.
 * No real client, credentials or wall-clock delay is needed.
 */
it.each([undefined, "The turn exceeded its bound."])(
  "keeps a startup abort (%s), settles once and accepts the next prompt",
  async (failure) => {
    let stopped = false;
    let finishFirst: (() => void) | undefined;
    const { factory, harness } = scriptedClaudeQuery({
      onInput: (message, emit) => {
        emit({ type: "system", subtype: "session_state_changed", state: "running" });
        emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
        if (message.message.content === "Continue the work.") {
          emit({ type: "result", subtype: "success", is_error: false, result: "Continued." });
          emit({ type: "system", subtype: "session_state_changed", state: "idle" });
        } else {
          // Control and input have separate queues. The real client emits
          // running before its result even if control arrived first.
          finishFirst = () => {
            emit({ type: "result", subtype: "success", is_error: false, result: "" });
            emit({ type: "system", subtype: "session_state_changed", state: "idle" });
          };
          if (stopped) finishFirst();
        }
      },
      onInterrupt: () => {
        stopped = true;
        finishFirst?.();
      },
    });
    const session = await scriptedClaudeFactory({
      configDir: "/accounts/startup-stop",
      query: factory,
    }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    const turn = session.prompt("Start the work.");
    // Observe rejection even when a failing assertion ends the stand-in.
    void turn.catch(() => {});
    try {
      // prompt() cannot have attached before this synchronous abort call.
      await session.abort(failure);
      await vi.waitFor(() => expect(harness().inputs).toHaveLength(1));
      expect(harness().interrupts()).toBe(1);
      await turn;
      expect(session.isStreaming()).toBe(false);
      expect(events.filter((event) => event.type === "turn_failed")).toEqual(
        failure ? [{ type: "turn_failed", taskId: "task-1", error: failure }] : [],
      );
      expect(events.filter((event) => event.type === "turn_closed")).toHaveLength(1);
      await session.prompt("Continue the work.");
      expect(harness().interrupts()).toBe(1);
      expect(events.filter((event) => event.type === "turn_closed")).toHaveLength(2);
    } finally {
      // Also release the deliberately unresponsive baseline client after
      // the expected failing assertion; no test-owned query outlives it.
      harness().end();
      await turn.catch(() => {});
      session.dispose();
      await session.closed();
    }
  },
);

it("returns early steers after an attachment failure and releases its lease", async () => {
  const { hasActiveSession } = await import("./claudeStoreLease");
  const configDir = "/accounts/attachment-failure";
  const session = await scriptedClaudeFactory({
    configDir,
    query: () => {
      throw new Error("Client could not start.");
    },
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const turn = session.prompt("Start the work.");
  await session.steer("Keep this instruction.");
  await expect(turn).rejects.toThrow("Client could not start.");
  expect(session.isStreaming()).toBe(false);
  expect(session.takeUndeliveredSteers()).toEqual(["Keep this instruction."]);
  expect(session.takeUndeliveredSteers()).toEqual([]);
  expect(hasActiveSession(configDir)).toBe(false);
  session.dispose();
  await session.closed();
});

// Intent: row 7 of the implicit state machine audit - a resumed session
// whose transcript copy cannot be read hands its hold on the account's
// store back, or every later renewal stands down until a restart.
it("releases its lease when a resumed session's transcript copy cannot be read", async () => {
  const { hasActiveSession } = await import("./claudeStoreLease");
  const configDir = scratchDir("infinitary-claude-unreadable-copy-");
  const recordDir = scratchDir("infinitary-claude-unreadable-record-");
  const cwd = "/worktree";
  const recorded = "0b7e3a52-5f1c-4c7e-9d3a-2f6b8e1c4a90";
  // The client's transcript, so the session resumes, and the app's copy of
  // it, which this account cannot open.
  const line = `${JSON.stringify({ type: "assistant", uuid: "a1", message: { model: "claude-opus-5-5", content: [] } })}\n`;
  const project = join(configDir, "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, `${recorded}.jsonl`), line);
  const copy = join(recordDir, `${recorded}.jsonl`);
  writeFileSync(copy, line);
  chmodSync(copy, 0o000);
  try {
    const { factory, attachments } = scriptedClaudeQuery({ onInput: () => {} });
    const session = await scriptedClaudeFactory({ configDir, query: factory }).open(
      codingSpec({
        binding: { backend: "claude", accountId: "claude" },
        cwd,
        recordDir,
        resume: { backend: "claude", sessionId: recorded },
      }),
    );
    await expect(session.prompt("Carry on.")).rejects.toThrow(/EACCES/);
    expect(attachments).toEqual([]);
    expect(hasActiveSession(configDir)).toBe(false);
    session.dispose();
    await session.closed();
  } finally {
    chmodSync(copy, 0o600);
  }
});

it("safe-stops before sending a starting prompt and returns its early steer", async () => {
  const { StoppedBeforeStartError } = await import("../session/session");
  const { factory, attachments } = scriptedClaudeQuery({ onInput: () => {} });
  const session = await scriptedClaudeFactory({
    configDir: "/accounts/starting-safe-stop",
    query: factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const turn = session.prompt("Start the work.");
  const rejected = expect(turn).rejects.toBeInstanceOf(StoppedBeforeStartError);
  await session.steer("Keep this instruction.");
  await expect(session.stopSafely?.()).resolves.toBe("stopped");
  await rejected;
  expect(attachments.flatMap((attachment) => attachment.inputs)).toEqual([]);
  expect(session.takeUndeliveredSteers()).toEqual(["Keep this instruction."]);
  session.dispose();
  await session.closed();
});

it("disposes a starting prompt only after interrupting the attached client", async () => {
  const { factory, harness } = scriptedClaudeQuery({
    onInput: (message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
    },
    onInterrupt: (emit) => {
      emit({ type: "result", subtype: "success", is_error: false, result: "" });
      emit({ type: "system", subtype: "session_state_changed", state: "idle" });
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: "/accounts/starting-dispose",
    query: factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const turn = session.prompt("Start the work.");
  session.dispose();
  await turn;
  await session.closed();
  expect(harness().inputs).toHaveLength(1);
  expect(harness().interrupts()).toBe(1);
  expect(harness().closed()).toBe(true);
  await expect(session.prompt("Cannot start.")).rejects.toThrow("This Claude session has ended.");
  await expect(session.steer("Cannot steer.")).rejects.toThrow("This Claude session has ended.");
});

it("settles a rejected interrupt at the host tick and remains reusable", async () => {
  const { TICK_PERIOD_MS } = await import("../orchestrator/ticker");
  let now = 0;
  const ticks = new Set<(now: number) => void>();
  const notes: string[] = [];
  const { factory, harness } = scriptedClaudeQuery({
    onInput: (message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
    },
    onInterrupt: () => {
      throw new Error("Client did not answer.");
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: "/accounts/interrupt-rejection",
    query: factory,
    log: (line) => notes.push(line),
    clock: {
      now: () => now,
      register: (_name, _every, run) => {
        ticks.add(run);
        return () => {
          ticks.delete(run);
        };
      },
    },
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  const turn = session.prompt("Start the work.");
  await vi.waitFor(() => expect(harness().inputs).toHaveLength(1));
  await session.abort("The turn exceeded its bound.");
  expect(notes).toContain("interrupt failed: Error: Client did not answer.");
  now += TICK_PERIOD_MS;
  for (const tick of ticks) tick(now);
  await turn;
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([
    { type: "turn_failed", taskId: "task-1", error: "The turn exceeded its bound." },
  ]);
  expect(events.filter((event) => event.type === "turn_closed")).toHaveLength(1);
  expect(session.isStreaming()).toBe(false);
  session.dispose();
  await session.closed();
});

it("still reports a prompt acknowledgement arriving after idle", async () => {
  const { sha256 } = await import("./claudeSessionRecord");
  const text = "Keep the recorded input notification.";
  const { factory } = scriptedClaudeQuery({
    onInput: (message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
      emit({ type: "system", subtype: "session_state_changed", state: "idle" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: "/accounts/late-acknowledgement",
    query: factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  try {
    await session.prompt(text);
    await session.detach();
    expect(events).toContainEqual({
      type: "input_read",
      textSha256: sha256(text),
      entry: expect.stringMatching(/^id:./),
    });
  } finally {
    session.dispose();
    await session.closed();
  }
});

// A prompt the client acknowledges only once the next turn started is still read, by the order its
// owner gave it, so its rows are noted where it was saved, never on the newer prompt.
it("reports a prompt's acknowledgement arriving after the next prompt started, by its order", async () => {
  const { sha256 } = await import("./claudeSessionRecord");
  const uuids: string[] = [];
  const { factory } = scriptedClaudeQuery({
    onInput: (message, emit) => {
      uuids.push(String(message.uuid));
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      if (uuids.length === 2) {
        emit({ type: "user", isReplay: true, uuid: uuids[0], message: message.message });
        emit({ type: "user", isReplay: true, uuid: uuids[1], message: message.message });
      }
      emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
      emit({ type: "system", subtype: "session_state_changed", state: "idle" });
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: "/accounts/later-acknowledgement",
    query: factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  try {
    await session.prompt("Do it.", undefined, "order-first");
    await session.prompt("Do it.", undefined, "order-second");
    expect(events.filter((event) => event.type === "input_read")).toEqual([
      {
        type: "input_read",
        textSha256: sha256("Do it."),
        entry: `id:${uuids[0]}`,
        order: "order-first",
      },
      {
        type: "input_read",
        textSha256: sha256("Do it."),
        entry: `id:${uuids[1]}`,
        order: "order-second",
      },
    ]);
  } finally {
    session.dispose();
    await session.closed();
  }
});

// The racing prompt must not be sent again if the SDK puts its replay immediately after idle.
it("keeps a joined prompt read when its replay follows idle", async () => {
  const guidance = "Check the navigation too.";
  let continueWork: (() => void) | undefined;
  let finishWork: (() => void) | undefined;
  const { factory } = scriptedClaudeQuery({
    onInput: (message, emit) => {
      if (message.message.content !== guidance) {
        continueWork = () =>
          emit({ type: "system", subtype: "session_state_changed", state: "running" });
        finishWork = () =>
          emit({ type: "system", subtype: "session_state_changed", state: "idle" });
        continueWork();
        emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
      }
      emit({ type: "result", subtype: "success", is_error: false, result: "The checks passed." });
      emit({ type: "system", subtype: "session_state_changed", state: "idle" });
      if (message.message.content === guidance) {
        continueWork?.();
        emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
      }
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: "/accounts/joined-late-ack",
    query: factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const starts: boolean[] = [];
  let settled = false;
  session.subscribe((event) => {
    if (event.type === "continuation_started") starts.push(settled);
  });
  try {
    await session.prompt("Check the footer.");
    continueWork?.();
    await vi.waitFor(() => expect(session.isStreaming()).toBe(true));
    expect(session.promptOrJoin).toBeDefined();
    const disposition = await session.promptOrJoin?.(guidance);
    settled = true;
    expect(disposition).toBeUndefined();
    await vi.waitFor(() => expect(starts).toEqual([false, true]));
  } finally {
    finishWork?.();
    session.dispose();
    await session.closed();
  }
});

it("drains a wedged continuation's interrupted result without a new failure", async () => {
  const { TICK_PERIOD_MS } = await import("../orchestrator/ticker");
  let now = 0;
  const ticks = new Set<(now: number) => void>();
  const { factory, harness } = scriptedClaudeQuery({
    onInput: (message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
      emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
      emit({ type: "system", subtype: "session_state_changed", state: "idle" });
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: "/accounts/continuation-drain",
    query: factory,
    clock: {
      now: () => now,
      register: (_name, _every, run) => {
        ticks.add(run);
        return () => {
          ticks.delete(run);
        };
      },
    },
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  await session.prompt("Start the work.");
  harness().emit({ type: "system", subtype: "session_state_changed", state: "running" });
  await vi.waitFor(() => expect(session.isStreaming()).toBe(true));
  await session.abort();
  harness().emit({
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    errors: ["Interrupted."],
  });
  // The buffered result has not reached the pump when this synchronous
  // tick stops the client. Its result must still classify as interrupted.
  now += TICK_PERIOD_MS;
  for (const tick of ticks) tick(now);
  await session.detach();
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
  expect(events.filter((event) => event.type === "continuation_ended")).toHaveLength(1);
  session.dispose();
  await session.closed();
});

// Intent: a priced first-mate result must not
// announce success before the failure that protects its runaway streak.
it("announces a failed first-mate result before its queued usage boundary", async () => {
  const call: ClaudeCallCost = {
    requestId: "req_failed_cost",
    model: "claude-haiku-4-5",
    input: 42,
    output: 7,
    cost: 0.000077,
  };
  let receive: ((report: ClaudeCallCost) => void) | undefined;
  const { factory } = scriptedClaudeQuery({
    onInput: (_message, emit) => {
      emit({
        type: "stream_event",
        event: { type: "message_start", message: { id: "msg_failed_cost", model: call.model } },
      });
      emit({
        type: "assistant",
        request_id: call.requestId,
        message: { id: "msg_failed_cost", model: call.model, content: [] },
      });
      emit({ type: "stream_event", event: { type: "message_stop" } });
      if (!receive) throw new Error("the cost receiver was not attached");
      receive(call);
      // The pinned client's synthetic output-cap error, after its last API call.
      emit({
        type: "assistant",
        error: "max_output_tokens",
        message: {
          content: [{ type: "text", text: "The response exceeded the output token maximum." }],
        },
      });
      emit({
        type: "result",
        is_error: true,
        result: "The response exceeded the output token maximum.",
        modelUsage: {
          [call.model]: { inputTokens: call.input, outputTokens: call.output, costUSD: call.cost },
        },
      });
    },
  });
  const dir = scratchDir("infinitary-claude-priced-failure-");
  const session = await scriptedClaudeFactory({
    configDir: dir,
    query: factory,
    costReportingAllowed: async () => true,
    costReports: {
      subscribe: async (_id, report) => {
        receive = report;
        return { env: {}, redact: (text) => text, close: () => {} };
      },
    },
  }).open(
    seatSpec({
      cwd: dir,
      sessionsDir: dir,
      binding: { backend: "claude", accountId: "dummy" },
      model: { provider: "anthropic-claude", id: call.model },
      tools: [],
    }),
  );
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  try {
    await session.prompt("Summarize the result.");
    const failure = events.findIndex((event) => event.type === "turn_failed");
    expect(failure).toBeGreaterThanOrEqual(0);
    expect(events.findIndex((event) => event.type === "turn_end")).toBeGreaterThan(failure);
    expect(events.filter((event) => event.type === "turn_end" && event.usage?.cost)).toHaveLength(
      1,
    );
  } finally {
    session.dispose();
    await session.closed();
  }
});

/**
 * Intent: a refusal is told with what the provider said and the facts a
 * later reader needs to judge it - the typed error, the status and the
 * request id, the client's version, the session, whether the client resumed
 * it, and when the turn began - and a clean turn says when it began, so the
 * account can tell a refusal from before a sign-in from one after it
 * (docs/quota.md, "Typed cut-offs"). The scripted client says what the real
 * one measured: running, the init message, the typed error, the result.
 */
describe("a turn's outcome, told with the facts a refusal is judged by", () => {
  const ACCOUNT = "acct_claude_evidence";
  const running = { type: "system", subtype: "session_state_changed", state: "running" };
  const idle = { type: "system", subtype: "session_state_changed", state: "idle" };
  const init = (version: string) => ({
    type: "system",
    subtype: "init",
    claude_code_version: version,
    model: "claude-opus-5-5",
    session_id: "from-the-client",
  });
  const refusal = {
    type: "assistant",
    parent_tool_use_id: null,
    message: { content: [] },
    error: "oauth_org_not_allowed",
    request_id: "req_011CZevidence",
  };
  const refusedResult = {
    type: "result",
    subtype: "success",
    is_error: true,
    api_error_status: 403,
    result: "OAuth authentication is currently not allowed for this organization.",
    total_cost_usd: 0,
    modelUsage: {},
  };
  const cleanResult = {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Aye.",
    total_cost_usd: 0,
    modelUsage: {},
  };

  function clockAt(start: number) {
    const clock = { now: start };
    return {
      clock,
      deps: { clock: { now: () => clock.now, register: () => () => {} } },
    };
  }

  it("carries the typed error, the request id, the client, the session and when the turn began on a refusal", async () => {
    const { clock, deps } = clockAt(1_000);
    const { factory } = scriptedClaudeQuery({
      onInput: (message, emit) => {
        emit(running);
        emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
        emit(init("2.1.300"));
        // The refusal comes a while after the turn began.
        clock.now = 9_000;
        emit(refusal);
        emit(refusedResult);
        emit(idle);
      },
    });
    const session = await scriptedClaudeFactory({
      configDir: scratchDir("infinitary-claude-evidence-"),
      query: factory,
      ...deps,
    }).open(codingSpec({ binding: { backend: "claude", accountId: ACCOUNT }, cwd: "/worktree" }));
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.prompt("Start the work.");
      const failed = events.filter((event) => event.type === "turn_failed");
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({
        cutOff: {
          class: "refused",
          evidence: {
            error: "oauth_org_not_allowed",
            status: 403,
            requestId: "req_011CZevidence",
            clientVersion: "2.1.300",
            sessionId: session.sessionId,
            resumed: false,
            turnStartedAt: 1_000,
          },
        },
      });
    } finally {
      session.dispose();
      await session.closed();
    }
  });

  it("says a client that resumed the session resumed it", async () => {
    const configDir = scratchDir("infinitary-claude-evidence-resume-");
    const recordDir = scratchDir("infinitary-claude-evidence-record-");
    const cwd = "/worktree";
    const recorded = "5d7e3a52-5f1c-4c7e-9d3a-2f6b8e1c4a91";
    const line = `${JSON.stringify({ type: "assistant", uuid: "a1", message: { model: "claude-opus-5-5", content: [] } })}\n`;
    const project = join(configDir, "projects", encodeClaudeProjectDir(cwd));
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${recorded}.jsonl`), line);
    writeFileSync(join(recordDir, `${recorded}.jsonl`), line);
    const { clock, deps } = clockAt(2_000);
    const { factory } = scriptedClaudeQuery({
      onInput: (message, emit) => {
        emit(running);
        emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
        clock.now = 2_500;
        emit(refusal);
        emit(refusedResult);
        emit(idle);
      },
    });
    const session = await scriptedClaudeFactory({ configDir, query: factory, ...deps }).open(
      codingSpec({
        binding: { backend: "claude", accountId: ACCOUNT },
        cwd,
        recordDir,
        resume: { backend: "claude", sessionId: recorded },
      }),
    );
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.prompt("Carry on.");
      expect(events.find((event) => event.type === "turn_failed")).toMatchObject({
        cutOff: { class: "refused", evidence: { resumed: true, turnStartedAt: 2_000 } },
      });
    } finally {
      session.dispose();
      await session.closed();
    }
  });

  it("tells a clean turn's start to whoever hears the account was served", async () => {
    const { clock, deps } = clockAt(3_000);
    const served: [string, number | undefined][] = [];
    const { factory } = scriptedClaudeQuery({
      onInput: (message, emit) => {
        emit(running);
        emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
        clock.now = 3_800;
        emit(cleanResult);
        emit(idle);
      },
    });
    const session = await scriptedClaudeFactory({
      configDir: scratchDir("infinitary-claude-evidence-served-"),
      query: factory,
      onServed: (accountId, startedAt) => served.push([accountId, startedAt]),
      ...deps,
    }).open(codingSpec({ binding: { backend: "claude", accountId: ACCOUNT }, cwd: "/worktree" }));
    try {
      await session.prompt("Start the work.");
      expect(served).toEqual([[ACCOUNT, 3_000]]);
    } finally {
      session.dispose();
      await session.closed();
    }
  });

  it("puts no evidence on a spent allowance: its reset is the fact", async () => {
    const { deps } = clockAt(4_000);
    const { factory } = scriptedClaudeQuery({
      onInput: (message, emit) => {
        emit(running);
        emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
        emit({
          type: "rate_limit_event",
          rate_limit_info: {
            status: "rejected",
            resetsAt: 1_800_000_000,
            rateLimitType: "five_hour",
          },
        });
        emit({ type: "assistant", message: { content: [] }, error: "rate_limit" });
        emit({ ...refusedResult, api_error_status: 429, result: "You've hit your limit." });
        emit(idle);
      },
    });
    const session = await scriptedClaudeFactory({
      configDir: scratchDir("infinitary-claude-evidence-spent-"),
      query: factory,
      ...deps,
    }).open(codingSpec({ binding: { backend: "claude", accountId: ACCOUNT }, cwd: "/worktree" }));
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.prompt("Start the work.");
      expect(events.find((event) => event.type === "turn_failed")).toMatchObject({
        cutOff: { class: "no_headroom", resetsAt: 1_800_000_000_000 },
      });
      const failed = events.find((event) => event.type === "turn_failed");
      expect(failed && "cutOff" in failed ? failed.cutOff : undefined).not.toHaveProperty(
        "evidence",
      );
    } finally {
      session.dispose();
      await session.closed();
    }
  });
});
