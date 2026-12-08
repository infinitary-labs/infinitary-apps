import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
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
import { defaultGrokProgram } from "./cursorAgentAuth";
import { cursorAgentAccountHome, hasCursorAgentTokenFile } from "./cursorAgentFolder";
import { createCursorAgentSessionFactory } from "./session";

/**
 * Intent: outside request #379, "use that cursor subscription for these
 * models", and its approved plan's crewmate backend: "the app's tools over
 * loopback MCP with a per-session key, allow-once permissions, cancel,
 * resume by a prefixed token, the app's own record", with "one opt-in live
 * test [that] spends one turn after asking". The installed Grok Build
 * program, signed in to Cursor in a scratch account folder the app's own
 * sign-in made, runs a crewmate's turn on the model named here, with the
 * app's real crewmate tool list, every tool answering through a stand-in so
 * nothing reaches the person's cards, tasks or project host. A pass-through
 * (`tests/helpers/acpTap.ts`) keeps what the program itself sent and
 * answered, which the checks read.
 *
 * OPT-IN ONLY, never in CI: each check spends the person's Cursor plan, so
 * a crewmate asks the person first, for each check by its name, and a run
 * makes exactly the one check named.
 *   INFINITARY_CURSOR_AGENT_LIVE_ACCOUNT   the account's folder,
 *     `<store>/accounts/cursor-agent/<id>`, in which the app's own sign-in
 *     ran, with its store outside the person's home folder
 *   INFINITARY_CURSOR_AGENT_LIVE_MODEL     a model the plan offers, which
 *                                          the turn must run on
 *   INFINITARY_CURSOR_AGENT_LIVE_CHECK     `turn`: one turn, a call of the
 *     app's tool and one shell command; `resume`: two short turns, the
 *     second in the conversation reopened by its token; `cancel`: one turn
 *     stopped early
 *   INFINITARY_CURSOR_AGENT_LIVE_EVIDENCE  optional: a folder that keeps
 *                                          the check's protocol log
 * It never starts a sign-in: a signed-out folder fails with the signed-out
 * words, and a folder the program would load anything of the person's from
 * fails with the refusal naming it.
 */

const ACCOUNT = process.env.INFINITARY_CURSOR_AGENT_LIVE_ACCOUNT ?? "";
const MODEL = process.env.INFINITARY_CURSOR_AGENT_LIVE_MODEL ?? "";
const CHECK = process.env.INFINITARY_CURSOR_AGENT_LIVE_CHECK ?? "";
const EVIDENCE = process.env.INFINITARY_CURSOR_AGENT_LIVE_EVIDENCE ?? "";
const LIVE = ACCOUNT !== "";
// No turn runs without the model it must run on, so nothing spends the plan on the program's own pick.
const runs = (check: "turn" | "resume" | "cancel") => LIVE && MODEL !== "" && CHECK === check;

const TAP = join(import.meta.dirname, "../../../tests/helpers/acpTap.ts");

// A cold program start, its isolation check, a model choice and a turn with tool calls.
vi.setConfig({ testTimeout: 300_000 });

/**
 * The account's home the check runs in, refused before anything is written
 * there unless it is the app's own layout for a Cursor account
 * (`cursorAgentAccountHome`), with no link in the folders the session
 * writes, a store outside the person's home folder (where the app's own
 * data and the program's own folders live) and a saved sign-in.
 */
function scratchAccountHome(accountDir: string): string {
  const real = realpathSync(accountDir);
  if (
    basename(dirname(real)) !== CURSOR_AGENT_PROVIDER_ID ||
    basename(dirname(dirname(real))) !== "accounts"
  ) {
    throw new Error(`${real} is not an account folder in an app's store`);
  }
  const store = dirname(dirname(dirname(real)));
  for (const personal of new Set([homedir(), userInfo().homedir])) {
    const where = relative(realpathSync(personal), store);
    if (where === "" || (!where.startsWith("..") && !isAbsolute(where))) {
      throw new Error(`${store} lies in the person's home folder, not a scratch store`);
    }
  }
  const home = cursorAgentAccountHome(real);
  for (const written of [home, join(home, ".grok")]) {
    if (existsSync(written) && realpathSync(written) !== written) {
      throw new Error(`${written} is a link to another folder`);
    }
  }
  if (!hasCursorAgentTokenFile(home)) throw new Error(`${home} holds no Cursor sign-in`);
  return home;
}

/** One line of the pass-through's log. */
type Tapped = {
  pid?: number;
  to?: {
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
  };
  from?: {
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: Record<string, unknown>;
  };
};

/** A crewmate's session factory and spec on the scratch account, in a scratch working copy. */
function crewmate(instructions: string) {
  const home = scratchAccountHome(ACCOUNT);
  const root = scratchDir("infinitary-cursor-agent-live-");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  const tapLog = join(root, "acp.jsonl");
  const delegate = crewmateToolDelegate();
  const factory = createCursorAgentSessionFactory({
    clientVersion: "0.0.0-live",
    accountHome: () => home,
    program: (env) => {
      const real = defaultGrokProgram(env);
      return real && { command: process.execPath, args: [TAP, tapLog, real.command, ...real.args] };
    },
  });
  const spec = codingSpec({
    binding: { backend: "cursor-agent", accountId: basename(ACCOUNT) },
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
  const tapped = (): Tapped[] =>
    existsSync(tapLog)
      ? readFileSync(tapLog, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Tapped)
      : [];
  const keep = (name: string) => {
    if (!EVIDENCE) return;
    mkdirSync(EVIDENCE, { recursive: true });
    copyFileSync(tapLog, join(EVIDENCE, `${name}.acp.jsonl`));
  };
  return { open, delegate, tapped, keep };
}

function failures(events: readonly SessionEvent[]): string[] {
  return events.flatMap((event) => (event.type === "turn_failed" ? [event.error] : []));
}

/** Each prompt the client sent, with the program's answer to it. */
function prompts(tapped: readonly Tapped[]) {
  return tapped.flatMap((line) => {
    const sent = line.to;
    if (sent?.method !== "session/prompt") return [];
    const answer = tapped.find((other) => other.from?.id === sent.id && !other.from?.method)?.from;
    return [
      {
        blocks: (sent.params?.prompt ?? []) as { type: string; text?: string }[],
        answer: answer?.result as { stopReason?: string; _meta?: { modelId?: string } } | undefined,
      },
    ];
  });
}

/** Whether a process is still running. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Every program process the pass-through started, by its id. */
function programs(tapped: readonly Tapped[]): number[] {
  return tapped.flatMap((line) => (typeof line.pid === "number" ? [line.pid] : []));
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
  it("names a signed-in scratch account, the model and one check", () => {
    expect(() => scratchAccountHome(ACCOUNT)).not.toThrow();
    expect(MODEL, "INFINITARY_CURSOR_AGENT_LIVE_MODEL").not.toBe("");
    expect(["turn", "resume", "cancel"]).toContain(CHECK);
  });

  it.runIf(runs("turn"))(
    "runs a crewmate's turn on the named model with the app's tool and a shell command",
    async () => {
      const instructions =
        "You are a crewmate checking your tools. Keep every answer to one short line. The word for this check is HERON.";
      const { open, delegate, tapped, keep } = crewmate(instructions);
      const first = await open();
      try {
        await first.session.prompt(
          'Call the tool note_progress once with the text "Live check", then run the shell command `echo "$HOME"` once. Then answer with the check\'s word only.',
        );
      } finally {
        await closed(first.session);
        keep("turn");
      }
      expect(failures(first.events)).toEqual([]);
      const log = tapped();

      // The program's own answer to the prompt names the model the turn ran on.
      const [turn, ...more] = prompts(log);
      expect(more).toEqual([]);
      expect(turn?.answer?.stopReason).toBe("end_turn");
      expect(turn?.answer?._meta?.modelId).toBe(MODEL);
      // The app's instructions lead the first prompt, before the person's words.
      expect(turn?.blocks[0]?.text).toContain(instructions);
      expect(turn?.blocks.at(-1)?.text).toContain("note_progress");

      // Every permission the program asked was answered with its allow-once option.
      const asked = log.filter((line) => line.from?.method === "session/request_permission");
      expect(asked.length).toBeGreaterThan(0);
      for (const ask of asked) {
        const options = (ask.from?.params?.options ?? []) as { optionId: string; kind: string }[];
        const once = options.find((option) => option.kind === "allow_once")?.optionId;
        const answer = log.find((line) => line.to?.id === ask.from?.id && !line.to?.method)?.to;
        expect(once).toBeDefined();
        expect(answer?.result).toEqual({ outcome: { outcome: "selected", optionId: once } });
      }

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

      // The program's own shell call ran the command and answered with the
      // person's home while the program ran in the account's.
      const updates = log.flatMap((line) =>
        line.from?.method === "session/update"
          ? [(line.from.params?.update ?? {}) as { toolCallId?: string; status?: string }]
          : [],
      );
      const shellCalls = new Set(
        updates
          .filter(
            (update) => update.toolCallId && JSON.stringify(update).includes('echo \\"$HOME\\"'),
          )
          .map((update) => update.toolCallId as string),
      );
      const completed = [...shellCalls].filter((id) =>
        updates.some((update) => update.toolCallId === id && update.status === "completed"),
      );
      expect(completed).toHaveLength(1);
      const result = record.entries.find((entry) => {
        const message = entry.message as { role?: string; toolCallId?: string } | undefined;
        return message?.role === "toolResult" && message.toolCallId === completed[0];
      })?.message as { isError?: boolean; content?: { text?: string }[] } | undefined;
      expect(result?.isError).toBe(false);
      expect((result?.content ?? []).map((part) => part.text ?? "").join("\n")).toContain(
        hostEnv().HOME as string,
      );

      // No program process outlived its session.
      expect(programs(log).length).toBeGreaterThan(0);
      expect(programs(log).filter(running)).toEqual([]);
    },
  );

  it.runIf(runs("resume"))(
    "reopens a conversation by its token, and it remembers the earlier turn",
    async () => {
      const { open, tapped, keep } = crewmate(
        "You are a crewmate. Keep every answer to one short line.",
      );
      const first = await open();
      try {
        await first.session.prompt("The word to remember is HERON. Answer with OK only.");
      } finally {
        await closed(first.session);
      }
      expect(failures(first.events)).toEqual([]);
      const token = crewmateResumeToken(first.session.resume());
      expect(token).toBe(`cursor-agent:${first.session.sessionId}`);
      const second = await open(crewmateResume(token, "cursor-agent"));
      try {
        expect(second.session.sessionId).toBe(first.session.sessionId);
        await second.session.prompt("What word did I ask you to remember? Answer with it only.");
      } finally {
        await closed(second.session);
        keep("resume");
      }
      expect(failures(second.events)).toEqual([]);
      const log = tapped();
      expect(
        log.filter(
          (line) =>
            line.to?.method === "session/resume" &&
            line.to.params?.sessionId === first.session.sessionId,
        ),
      ).toHaveLength(1);
      expect(prompts(log).map((turn) => turn.answer?._meta?.modelId)).toEqual([MODEL, MODEL]);
      const said = second.events.flatMap((event) =>
        event.type === "turn_closed" ? [event.text ?? ""] : [],
      );
      expect(said.join(" ")).toMatch(/HERON/i);
      expect(programs(log).filter(running)).toEqual([]);
    },
  );

  it.runIf(runs("cancel"))("ends a turn stopped on request as stopped, not failed", async () => {
    const { open, tapped, keep } = crewmate("You are a crewmate. Answer without tools.");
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
      keep("cancel");
    }
    expect(failures(run.events)).toEqual([]);
    const stops = recordOf(run.session).entries.flatMap((entry) => {
      const message = entry.message as { role?: string; stopReason?: string } | undefined;
      return entry.type === "message" && message?.role === "assistant" ? [message.stopReason] : [];
    });
    expect(stops.at(-1)).toBe("aborted");
    const log = tapped();
    expect(log.some((line) => line.to?.method === "session/cancel")).toBe(true);
    // The stopped session's own program is gone once the session closed.
    expect(programs(log).length).toBeGreaterThan(0);
    expect(programs(log).filter(running)).toEqual([]);
  });
});
