import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { describe, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { crewmateResume, crewmateResumeToken } from "../orchestrator/crewSession";
import { CREWMATE_TOOLS } from "../pi/crewmateTaskTools";
import type { SessionEvent, SessionResume } from "../session/session";
import { bindTools } from "../session/tools";
import { readSession, sessionAssistantLines, sessionToolCalls } from "../storage/sessionReader";
import { createCursorAgentSessionFactory } from "./session";

/**
 * Intent: outside request #379, "use that cursor subscription for these
 * models", and its approved plan's crewmate backend: "the app's tools over
 * loopback MCP with a per-session key, allow-once permissions, cancel,
 * resume by a prefixed token, the app's own record". The installed Grok
 * Build program, signed in to Cursor in an account folder the app made,
 * runs a crewmate's turns on a model the plan serves, with the app's real
 * crewmate tool list, every tool answering through a stand-in so nothing
 * reaches the person's cards, tasks or project host.
 *
 * OPT-IN ONLY, never in CI: it spends three model turns of the person's
 * Cursor plan, so a crewmate asks the person first.
 *   INFINITARY_CURSOR_AGENT_LIVE_HOME  an account's `home` folder in which
 *                                      the app's own Connect signed in
 *   INFINITARY_CURSOR_AGENT_LIVE_MODEL a model the plan offers (optional;
 *                                      the program's own choice otherwise)
 * It never starts a sign-in: a signed-out folder fails with the signed-out
 * words, and a folder the program would load anything of the person's from
 * fails with the refusal naming it.
 */

const HOME = process.env.INFINITARY_CURSOR_AGENT_LIVE_HOME ?? "";
const MODEL = process.env.INFINITARY_CURSOR_AGENT_LIVE_MODEL;
const LIVE = HOME !== "";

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

describe.runIf(LIVE)("Cursor on this computer's Grok Build", () => {
  it("runs a crewmate's turn with the app's tools, reopens it by its token and stops a turn on request", async () => {
    const root = scratchDir("infinitary-cursor-agent-live-");
    const cwd = join(root, "project");
    mkdirSync(cwd, { recursive: true });
    const before = agentProcesses();
    const delegate = crewmateToolDelegate();
    const factory = createCursorAgentSessionFactory({
      clientVersion: "0.0.0-live",
      accountHome: () => HOME,
    });
    const spec = codingSpec({
      binding: { backend: "cursor-agent", accountId: "live" },
      cwd,
      instructions:
        "You are a crewmate checking your tools. Keep every answer to one short line. The word for this check is HERON.",
      tools: bindTools(CREWMATE_TOOLS, delegate),
      recordDir: join(root, "record"),
      ...(MODEL ? { model: { provider: CURSOR_AGENT_PROVIDER_ID, id: MODEL } } : {}),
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

    // One turn: the app's own tool, and one of the program's commands.
    const first = await open();
    try {
      await first.session.prompt(
        'Call the tool note_progress once with the text "Live check", then run the shell command `echo "$HOME"` once. Then answer with the check\'s word only.',
      );
    } finally {
      first.session.dispose();
      await first.session.closed();
    }
    const failures = (events: SessionEvent[]) =>
      events.flatMap((event) => (event.type === "turn_failed" ? [event.error] : []));
    expect(failures(first.events)).toEqual([]);
    expect(first.events).toContainEqual(
      expect.objectContaining({ type: "model_served", model: first.session.modelRef() }),
    );
    expect(first.events).toContainEqual(
      expect.objectContaining({ type: "turn_end", usage: expect.any(Object) }),
    );
    // The app's tool ran on the program's call: the stand-in heard it.
    expect(delegate.calls.map((call) => call.callback)).toContain("onProgress");
    const path = first.session.recordPath();
    if (!path) throw new Error("no record");
    const record = readSession(path);
    expect(record.dialect).toBe("pi");
    expect(sessionToolCalls(record.text, "pi").map((call) => call.name)).toContain("note_progress");
    expect(
      sessionAssistantLines(record.text, "pi")
        .flatMap((line) => line.texts)
        .join(" "),
    ).toMatch(/HERON/);
    // The program's own commands keep the person's home while it runs in the account's.
    expect(readFileSync(path, "utf8")).toContain(hostEnv().HOME as string);

    // Reopened by its token, the conversation remembers the first turn.
    const token = crewmateResumeToken(first.session.resume());
    expect(token?.startsWith("cursor-agent:")).toBe(true);
    const second = await open(crewmateResume(token, "cursor-agent"));
    try {
      expect(second.session.sessionId).toBe(first.session.sessionId);
      await second.session.prompt(
        "What text did you give note_progress in your last turn? Answer with that text only.",
      );
      expect(failures(second.events)).toEqual([]);
      const said = second.events.flatMap((event) =>
        event.type === "turn_closed" ? [event.text ?? ""] : [],
      );
      expect(said.join(" ")).toMatch(/Live check/i);

      // A turn stopped on request ends as stopped, not failed.
      const long = second.session.prompt(
        "Write the numbers from 1 to 400, one per line, with no tools.",
      );
      await vi.waitFor(
        () =>
          expect(
            second.events.filter((event) => event.type === "assistant_delta").length,
          ).toBeGreaterThan(1),
        { timeout: 120_000, interval: 100 },
      );
      await second.session.abort();
      await long;
      expect(second.session.isStreaming()).toBe(false);
      expect(failures(second.events)).toEqual([]);
    } finally {
      second.session.dispose();
      await second.session.closed();
    }
    // No conversation process of the program's own outlived its session.
    const left = [...agentProcesses()].filter((pid) => !before.has(pid));
    expect(left).toEqual([]);
  });
});
