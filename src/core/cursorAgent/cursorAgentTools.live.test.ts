import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { describe, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { crewmateResume, crewmateResumeToken } from "../orchestrator/crewSession";
import { CREWMATE_TOOLS } from "../pi/crewmateTaskTools";
import type { ModelSession, SessionEvent, SessionResume } from "../session/session";
import { bindTools } from "../session/tools";
import { readSession, sessionAssistantLines, sessionToolCalls } from "../storage/sessionReader";
import { createCursorAgentSessionFactory } from "./session";

/**
 * Intent: outside request #379, "use that cursor subscription for these
 * models", and its approved plan's crewmate backend: "the app's tools over
 * loopback MCP with a per-session key, allow-once permissions, cancel,
 * resume by a prefixed token, the app's own record", with "one opt-in live
 * test [that] spends one turn after asking". The installed Grok Build
 * program, signed in to Cursor in an account folder the app made, runs a
 * crewmate's turn on the model named here, with the app's real crewmate
 * tool list, every tool answering through a stand-in so nothing reaches
 * the person's cards, tasks or project host.
 *
 * OPT-IN ONLY, never in CI: each check spends the person's Cursor plan, so
 * a crewmate asks the person first, for each check by its name.
 *   INFINITARY_CURSOR_AGENT_LIVE_HOME   an account's `home` folder in which
 *                                       the app's own Connect signed in
 *   INFINITARY_CURSOR_AGENT_LIVE_MODEL  the model the plan offers that the
 *                                       turn must run on
 * With those two, one turn: a call of the app's tool and one shell command.
 *   INFINITARY_CURSOR_AGENT_LIVE_RESUME=1  also two short turns: one, then
 *                                          one more in the conversation
 *                                          reopened by its token
 *   INFINITARY_CURSOR_AGENT_LIVE_CANCEL=1  also one turn stopped early
 * It never starts a sign-in: a signed-out folder fails with the signed-out
 * words, and a folder the program would load anything of the person's from
 * fails with the refusal naming it.
 */

const HOME = process.env.INFINITARY_CURSOR_AGENT_LIVE_HOME ?? "";
const MODEL = process.env.INFINITARY_CURSOR_AGENT_LIVE_MODEL ?? "";
const LIVE = HOME !== "";
// No turn runs without the model it must run on, so nothing spends the plan on the program's own pick.
const READY = LIVE && MODEL !== "";
const RESUME = READY && process.env.INFINITARY_CURSOR_AGENT_LIVE_RESUME === "1";
const CANCEL = READY && process.env.INFINITARY_CURSOR_AGENT_LIVE_CANCEL === "1";

// A cold program start, its isolation check, a model choice and a turn with tool calls.
vi.setConfig({ testTimeout: 300_000 });

/** The program's conversation processes on this computer, by process id. */
function agentProcesses(): Set<string> {
  const lines = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n");
  return new Set(
    lines
      .filter((line) => /\bgrok agent --no-leader stdio\b/.test(line))
      .map((line) => line.trim().split(/\s+/)[0] ?? ""),
  );
}

/** A crewmate's session factory and spec on the signed-in folder, in a scratch working copy. */
function crewmate(instructions: string) {
  const root = scratchDir("infinitary-cursor-agent-live-");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  const delegate = crewmateToolDelegate();
  const factory = createCursorAgentSessionFactory({
    clientVersion: "0.0.0-live",
    accountHome: () => HOME,
  });
  const spec = codingSpec({
    binding: { backend: "cursor-agent", accountId: "live" },
    cwd,
    instructions,
    tools: bindTools(CREWMATE_TOOLS, delegate),
    recordDir: join(root, "record"),
    model: { provider: CURSOR_AGENT_PROVIDER_ID, id: MODEL },
  });
  const open = async (resume?: SessionResume) => {
    const session = await factory.open(
      resume && spec.shape.turns === "rolling"
        ? { ...spec, shape: { ...spec.shape, record: { ...spec.shape.record, resume } } }
        : spec,
    );
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    return { session, events };
  };
  return { open, delegate };
}

function failures(events: readonly SessionEvent[]): string[] {
  return events.flatMap((event) => (event.type === "turn_failed" ? [event.error] : []));
}

/** The session's record, read through the one reader as a Pi session's is. */
function recordOf(session: ModelSession) {
  const path = session.recordPath();
  if (!path) throw new Error("no record");
  return readSession(path);
}

async function closed(session: ModelSession): Promise<void> {
  session.dispose();
  await session.closed();
}

describe.runIf(LIVE)("Cursor on this computer's Grok Build", () => {
  it("names the model the turn must run on", () => {
    expect(MODEL, "INFINITARY_CURSOR_AGENT_LIVE_MODEL").not.toBe("");
  });

  it.runIf(READY)(
    "runs a crewmate's turn on the named model with the app's tool and a shell command",
    async () => {
      const before = agentProcesses();
      const { open, delegate } = crewmate(
        "You are a crewmate checking your tools. Keep every answer to one short line. The word for this check is HERON.",
      );
      const first = await open();
      try {
        await first.session.prompt(
          'Call the tool note_progress once with the text "Live check", then run the shell command `echo "$HOME"` once. Then answer with the check\'s word only.',
        );
      } finally {
        await closed(first.session);
      }
      expect(failures(first.events)).toEqual([]);
      expect(first.events).toContainEqual({
        type: "model_served",
        model: { provider: CURSOR_AGENT_PROVIDER_ID, id: MODEL },
      });
      expect(first.events).toContainEqual(
        expect.objectContaining({ type: "turn_end", usage: expect.any(Object) }),
      );
      // The app's tool ran on the program's call: the stand-in heard it.
      expect(delegate.calls.map((call) => call.callback)).toContain("onProgress");
      const record = recordOf(first.session);
      expect(record.dialect).toBe("pi");
      expect(sessionToolCalls(record.text, "pi").map((call) => call.name)).toContain(
        "note_progress",
      );
      expect(
        sessionAssistantLines(record.text, "pi")
          .flatMap((line) => line.texts)
          .join(" "),
      ).toMatch(/HERON/);
      // The program's own shell command answered with the person's home while
      // the program ran in the account's.
      const commandResults = record.entries.flatMap((entry) => {
        const message = entry.message as
          | { role?: string; toolName?: string; content?: { text?: string }[] }
          | undefined;
        return entry.type === "message" &&
          message?.role === "toolResult" &&
          message.toolName !== "note_progress"
          ? [(message.content ?? []).map((part) => part.text ?? "").join("\n")]
          : [];
      });
      expect(commandResults.some((text) => text.includes(hostEnv().HOME as string))).toBe(true);
      // No conversation process of the program's own outlived its session.
      expect([...agentProcesses()].filter((pid) => !before.has(pid))).toEqual([]);
    },
  );

  it.runIf(RESUME)(
    "reopens a conversation by its token, and it remembers the earlier turn",
    async () => {
      const { open } = crewmate("You are a crewmate. Keep every answer to one short line.");
      const first = await open();
      try {
        await first.session.prompt("The word to remember is HERON. Answer with OK only.");
      } finally {
        await closed(first.session);
      }
      expect(failures(first.events)).toEqual([]);
      const token = crewmateResumeToken(first.session.resume());
      expect(token?.startsWith("cursor-agent:")).toBe(true);
      const second = await open(crewmateResume(token, "cursor-agent"));
      try {
        expect(second.session.sessionId).toBe(first.session.sessionId);
        await second.session.prompt("What word did I ask you to remember? Answer with it only.");
      } finally {
        await closed(second.session);
      }
      expect(failures(second.events)).toEqual([]);
      const said = second.events.flatMap((event) =>
        event.type === "turn_closed" ? [event.text ?? ""] : [],
      );
      expect(said.join(" ")).toMatch(/HERON/i);
    },
  );

  it.runIf(CANCEL)("ends a turn stopped on request as stopped, not failed", async () => {
    const { open } = crewmate("You are a crewmate. Answer without tools.");
    const run = await open();
    try {
      const long = run.session.prompt("Write the numbers from 1 to 400, one per line.");
      await vi.waitFor(
        () =>
          expect(
            run.events.filter((event) => event.type === "assistant_delta").length,
          ).toBeGreaterThan(1),
        { timeout: 120_000, interval: 100 },
      );
      await run.session.abort();
      await long;
      expect(run.session.isStreaming()).toBe(false);
    } finally {
      await closed(run.session);
    }
    expect(failures(run.events)).toEqual([]);
    const stops = recordOf(run.session).entries.flatMap((entry) => {
      const message = entry.message as { role?: string; stopReason?: string } | undefined;
      return entry.type === "message" && message?.role === "assistant" ? [message.stopReason] : [];
    });
    expect(stops.at(-1)).toBe("aborted");
  });
});
