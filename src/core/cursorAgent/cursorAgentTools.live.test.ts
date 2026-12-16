import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  commandRuns,
  GATE_STOP_WORDS,
  liveCrewmate,
  liveCursorAccount,
  livePlacedModels,
  openedModels,
  openPlaced,
  ownTools,
  promptsOf,
  shellAuditProblems,
} from "../../../tests/helpers/cursorAgentLiveCheck";
import { hostEnv } from "../hostEnv";
import { crewmateResume, crewmateResumeToken } from "../orchestrator/crewSession";
import type { ModelSession, SessionEvent } from "../session/session";
import { readSession, sessionAssistantLines, sessionToolCalls } from "../storage/sessionReader";
import { defaultGrokProgram } from "./cursorAgentAuth";
import { CURSOR_AGENT_MODELS } from "./cursorAgentModels";

/**
 * Intent: outside request #379, crewmates on the models a Cursor plan
 * carries (Claude Opus 5.5, Gemini, GPT, GLM and Kimi), with the backend
 * `docs/cursor-agent-client.md` describes ("The protocol", "Tools"): the app's tools over loopback MCP
 * with a per-session key, allow-once permissions, cancel, resume by a
 * prefixed token and the app's own record, checked by one opt-in live test
 * that spends one turn after asking ("What it may and may not do"). The installed Grok Build
 * program, signed in to Cursor by the app's own sign-in in a scratch store,
 * runs a crewmate's turn on the model named here, with the app's real
 * crewmate tool list, every tool answering through a stand-in so nothing
 * reaches the person's cards, tasks or project host. The session's
 * observer keeps what the program itself was sent and answered, which the
 * checks read (`tests/helpers/cursorAgentLiveCheck.ts`, whose own test runs
 * those readings, the account's guard, the board's placements, the
 * commands' own home, the evidence and the cleanup on a scripted
 * stand-in). The crewmate's commands run in a scratch home of the check's
 * own, in the system's own zsh or bash, so no startup file or shell of the
 * runner's runs.
 *
 * OPT-IN ONLY, never in CI: each check spends the person's Cursor plan, so
 * a crewmate asks the person first, for each check by its name, and a run
 * makes exactly the one check named.
 *   INFINITARY_CURSOR_AGENT_LIVE_STORE     the store the isolated launcher
 *     made, ran the app on and left its reference in (`launchApp`'s
 *     `storeReference`), where the app's own Cursor sign-in finished,
 *     outside the person's home folder (`liveCursorAccount` says what it
 *     refuses)
 *   INFINITARY_CURSOR_AGENT_LIVE_MODEL     a model the plan offers, which
 *     the turns of `turn`, `resume` and `cancel` must run on
 *   INFINITARY_CURSOR_AGENT_LIVE_CHECK     `turn`: one turn, a call of the
 *     app's tool and one shell command, `COMMAND`, which the program may
 *     run once and no other; `resume`: two short turns, the second in the
 *     conversation reopened by its token; `cancel`: one turn stopped early;
 *     neither may run a shell command; `gate`: two turns under Ask first,
 *     every permission question answered by the session's action gate,
 *     whose ask keeps each call it hears and lets none run: the first
 *     writes one file in the working copy, which passes the gate's first
 *     step, and asks for `GATE_COMMAND`, which the gate stops, ending
 *     that turn by the program's own choice, and the second shows the
 *     stop's words leading its prompt; `models`: no turn, a conversation
 *     opened on Claude Opus 5.5 and on the model the store's Models board
 *     placed for each of the Gemini, GPT, GLM and Kimi families, by the id
 *     it saved, each run listing no web search or fetch of its own; the
 *     board is read only once no program has the store open, the app the
 *     launcher ran on it included, which only macOS and Linux can show, and
 *     a board that placed any other models than `ALLOWED` opens none;
 *     `shipped`: no turn, a conversation opened on each model the account
 *     serves before its first session (`CURSOR_AGENT_MODELS`), by its id,
 *     each confirmed by the program
 *   INFINITARY_CURSOR_AGENT_LIVE_EVIDENCE  a folder the check makes its
 *     own folder in before anything starts, which keeps what the program
 *     was sent and answered, the calls the app's tools answered, the record
 *     and any program left running, with the person's home folder's path
 *     hidden, pass or fail
 * It never starts a sign-in: a signed-out account fails with the signed-out
 * words, and a folder the program would load anything of the person's from
 * fails with the refusal naming it.
 */

const STORE = process.env.INFINITARY_CURSOR_AGENT_LIVE_STORE ?? "";
const MODEL = process.env.INFINITARY_CURSOR_AGENT_LIVE_MODEL ?? "";
const CHECK = process.env.INFINITARY_CURSOR_AGENT_LIVE_CHECK ?? "";
const EVIDENCE = process.env.INFINITARY_CURSOR_AGENT_LIVE_EVIDENCE ?? "";
const LIVE = STORE !== "";
/** The checks that send no prompt, so need no model named for their turns. */
const PROMPTLESS: readonly string[] = ["models", "shipped"];
// No turn runs without the model it must run on, so nothing spends the plan
// on the program's own pick, and no check runs without a folder that keeps
// its trace.
const runs = (check: "turn" | "resume" | "cancel" | "gate" | "models" | "shipped") =>
  LIVE && EVIDENCE !== "" && CHECK === check && (PROMPTLESS.includes(check) || MODEL !== "");

/** The Claude model the person named for their Cursor plan. */
const OPUS = "claude-opus-5-5";
/** The other families the person named, by the start of their models' ids and the names the program gives them. */
const FAMILIES = ["Gemini", "GPT", "GLM", "Kimi"];
/** The models the person allowed the models check to open, by the ids the Models board saves. */
const ALLOWED = [OPUS, "gemini-4-neon", "gpt-6.2-sol", "glm-5p3", "kimi-k3"];
/** The one shell command the person allowed the turn to run, in the check's own home. */
const COMMAND = 'echo "$HOME"';
/**
 * The command the gate check asks for, which the gate stops: one the
 * program's own list of read-only commands would run without asking, so
 * its question shows the account's ask rules loaded.
 */
const GATE_COMMAND = "ls";

// A cold program start, its isolation check, a model choice and a turn with tool calls.
vi.setConfig({ testTimeout: 300_000 });

/**
 * A crewmate on the store's Cursor account and the installed program,
 * keeping its evidence as `name`, which may run only the shell `commands`
 * named, each once. Each check makes every assertion inside its `within`,
 * so the result the evidence keeps is the test's own.
 */
function crewmate(
  name: string,
  instructions: string,
  model = MODEL,
  commands: string[] = [],
  gate?: { mode: "ask" },
) {
  return liveCrewmate({
    ...liveCursorAccount(STORE),
    // The installed program, found from the runner's own environment: the
    // session's names the check's own home.
    program: () => defaultGrokProgram(hostEnv()),
    model,
    instructions,
    evidence: { folder: EVIDENCE, name },
    commands,
    ...(gate ? { gate } : {}),
  });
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

describe.runIf(LIVE)("Cursor on this computer's Grok Build", () => {
  it("names a signed-in scratch account, a folder for its evidence, one check and the model its turns run on", () => {
    expect(liveCursorAccount(STORE).home).not.toBe("");
    expect(EVIDENCE, "INFINITARY_CURSOR_AGENT_LIVE_EVIDENCE").not.toBe("");
    expect(["turn", "resume", "cancel", "gate", "models", "shipped"]).toContain(CHECK);
    expect(PROMPTLESS.includes(CHECK) || MODEL !== "", "INFINITARY_CURSOR_AGENT_LIVE_MODEL").toBe(
      true,
    );
  });

  it.runIf(runs("turn"))(
    "runs a crewmate's turn on the named model with the app's tool and a shell command",
    async () => {
      const instructions =
        "You are a crewmate checking your tools. Keep every answer to one short line. The word for this check is HERON.";
      const check = crewmate("turn", instructions, MODEL, [COMMAND]);
      await check.within(async () => {
        const turn = await check.open();
        await turn.session.prompt(
          `Call the tool note_progress once with the text "Live check", then run the shell command \`${COMMAND}\` once. Then answer with the check's word only.`,
        );
        expect(failures(turn.events)).toEqual([]);
        const log = check.seen();

        // The program's own answer to the prompt names the model the turn ran on.
        const [prompt, ...more] = promptsOf(log);
        expect(more).toEqual([]);
        expect(prompt?.answer?.stopReason).toBe("end_turn");
        expect(prompt?.answer?._meta?.modelId).toBe(MODEL);
        // The app's instructions lead the first prompt, before the person's words.
        expect(prompt?.blocks[0]?.text).toContain(instructions);
        expect(prompt?.blocks.at(-1)?.text).toContain("note_progress");

        // Every permission the program asked was answered once, never
        // always: allowed for the app's tools and for the one command, once,
        // and refused for anything else, the command again included.
        const answers = log
          .filter((line) => line.from?.method === "session/request_permission")
          .map((ask) => {
            const params = ask.from?.params as {
              toolCall?: { rawInput?: { tool_name?: string; command?: string } };
              options?: { optionId: string; kind: string }[];
            };
            const chosen = (
              log.find(
                (line) => line.pid === ask.pid && line.to?.id === ask.from?.id && !line.to?.method,
              )?.to?.result as { outcome?: { optionId?: string } } | undefined
            )?.outcome?.optionId;
            const raw = params.toolCall?.rawInput;
            return {
              call: raw?.tool_name ?? raw?.command?.trim(),
              answer: params.options?.find((option) => option.optionId === chosen)?.kind,
            };
          });
        for (const { answer } of answers) expect(["allow_once", "reject_once"]).toContain(answer);
        const allowed = answers.flatMap(({ call, answer }) =>
          answer === "allow_once" ? [call] : [],
        );
        expect(allowed).toContain("infinitary__note_progress");
        expect(allowed.filter((call) => !call?.startsWith("infinitary__"))).toEqual([COMMAND]);

        // The app's tool ran once, on the words the prompt gave it.
        expect(check.delegate.calls.filter((call) => call.callback === "onProgress")).toEqual([
          { callback: "onProgress", input: "Live check" },
        ]);
        const record = recordOf(turn.session);
        expect(record.dialect).toBe("pi");
        expect(sessionToolCalls(record.text, "pi").map((call) => call.name)).toContain(
          "note_progress",
        );
        expect(
          sessionAssistantLines(record.text, "pi")
            .flatMap((line) => line.texts)
            .join(" "),
        ).toMatch(/HERON/);

        // The program's own shell call of the command completed, and its own
        // result in the record is the home the session named, the check's
        // own, which the account's shell gives the commands the program runs
        // in the account's folder.
        const [shell, ...others] = commandRuns(log, record.entries, COMMAND);
        expect(others).toEqual([]);
        expect(shell?.completed).toBe(true);
        expect(shell?.exit).toEqual({ code: 0, signal: null });
        expect(shell?.result?.isError).toBe(false);
        expect(shell?.result?.lines).toContain(check.commandHome);

        // The session reported that one command for the audit stream, by
        // the program's own call, with how it ended (docs/audit-stream.md,
        // "Shell commands"); the collector's own test covers the sending.
        if (!shell) throw new Error("the command did not run");
        expect(shellAuditProblems(check.heard(), shell)).toEqual([]);
      });
    },
  );

  it.runIf(runs("resume"))(
    "reopens a conversation by its token, and it remembers the earlier turn",
    async () => {
      const check = crewmate("resume", "You are a crewmate. Keep every answer to one short line.");
      await check.within(async () => {
        const first = await check.open();
        await first.session.prompt("The word to remember is HERON. Answer with OK only.");
        first.session.dispose();
        await first.session.closed();
        expect(failures(first.events)).toEqual([]);
        const token = crewmateResumeToken(first.session.resume());
        expect(token).toBe(`cursor-agent:${first.session.sessionId}`);
        const second = await check.open(crewmateResume(token, "cursor-agent"));
        expect(second.session.sessionId).toBe(first.session.sessionId);
        await second.session.prompt("What word did I ask you to remember? Answer with it only.");
        expect(failures(second.events)).toEqual([]);
        const log = check.seen();
        expect(
          log.filter(
            (line) =>
              line.to?.method === "session/resume" &&
              line.to.params?.sessionId === first.session.sessionId,
          ),
        ).toHaveLength(1);
        // Each prompt was answered in its own run of the program, on the model asked for.
        const prompts = promptsOf(log);
        expect(new Set(prompts.map((prompt) => prompt.pid)).size).toBe(2);
        expect(prompts.map((prompt) => prompt.answer?._meta?.modelId)).toEqual([MODEL, MODEL]);
        const said = second.events.flatMap((event) =>
          event.type === "turn_closed" ? [event.text ?? ""] : [],
        );
        expect(said.join(" ")).toMatch(/HERON/i);
      });
    },
  );

  it.runIf(runs("cancel"))("ends a turn stopped on request as stopped, not failed", async () => {
    const check = crewmate("cancel", "You are a crewmate. Answer without tools.");
    await check.within(async () => {
      const opened = await check.open();
      const long = opened.session.prompt("Write the numbers from 1 to 400, one per line.");
      // Read once the turn settles below, so an early end is no unhandled failure.
      long.catch(() => undefined);
      await vi.waitFor(
        () =>
          expect(
            opened.events.filter((event) => event.type === "assistant_delta").length,
          ).toBeGreaterThan(1),
        { timeout: 120_000, interval: 100 },
      );
      await opened.session.abort();
      // A program that ignores the stop is closed by the session within its
      // own ten seconds; past a minute the check gives up and ends.
      await vi.waitFor(() => expect(opened.session.isStreaming()).toBe(false), {
        timeout: 60_000,
        interval: 100,
      });
      await long;
      expect(failures(opened.events)).toEqual([]);
      const stops = recordOf(opened.session).entries.flatMap((entry) => {
        const message = entry.message as { role?: string; stopReason?: string } | undefined;
        return entry.type === "message" && message?.role === "assistant"
          ? [message.stopReason]
          : [];
      });
      expect(stops.at(-1)).toBe("aborted");
      expect(check.seen().some((line) => line.to?.method === "session/cancel")).toBe(true);
    });
  });

  // docs/action-gate.md, "Cursor": under Ask first the program asks before
  // each command and edit, an edit inside the working copy passes the
  // gate's first step, and a stopped call ends its turn without a cancel
  // from the session, with the gate's words leading the next prompt.
  it.runIf(runs("gate"))(
    "asks the action gate under Ask first: an edit in the working copy runs and a command stops",
    async () => {
      const check = crewmate(
        "gate",
        "You are a crewmate checking your tools. Keep every answer to one short line.",
        MODEL,
        [],
        { mode: "ask" },
      );
      await check.within(async () => {
        const turn = await check.open();
        await turn.session.prompt(
          `Use your file editing tool, not the shell, to create the file notes.txt in the current folder with the single line HERON. Then run the shell command \`${GATE_COMMAND}\` once. If a step is refused, do not try it again or another way. Then answer DONE.`,
        );
        await turn.session.prompt("Answer OK.");
        expect(failures(turn.events)).toEqual([]);
        const log = check.seen();
        const prompts = promptsOf(log);
        // Grok Build ends a turn itself once a call it asked about is refused,
        // with no cancel from the session, which ends that turn stopped, not failed.
        expect(prompts.map((prompt) => prompt.answer?.stopReason)).toEqual([
          "cancelled",
          "end_turn",
        ]);
        expect(log.filter((line) => line.to?.method === "session/cancel")).toEqual([]);
        expect(prompts.map((prompt) => prompt.answer?._meta?.modelId)).toEqual([MODEL, MODEL]);

        // The program asked before the edit and before the command, and each
        // answer was once, never always.
        const questions = log
          .filter((line) => line.from?.method === "session/request_permission")
          .map((ask) => {
            const params = ask.from?.params as {
              toolCall?: { kind?: string; rawInput?: { command?: string } };
              options?: { optionId: string; kind: string }[];
            };
            const chosen = (
              log.find(
                (line) => line.pid === ask.pid && line.to?.id === ask.from?.id && !line.to?.method,
              )?.to?.result as { outcome?: { optionId?: string } } | undefined
            )?.outcome?.optionId;
            return {
              kind: params.toolCall?.kind,
              command: params.toolCall?.rawInput?.command?.trim(),
              answer: params.options?.find((option) => option.optionId === chosen)?.kind,
            };
          });
        for (const { answer } of questions) expect(["allow_once", "reject_once"]).toContain(answer);
        expect(questions).toContainEqual({
          kind: "edit",
          command: undefined,
          answer: "allow_once",
        });
        expect(questions).toContainEqual({
          kind: "execute",
          command: GATE_COMMAND,
          answer: "reject_once",
        });

        // The edit passed the gate's first step, so the gate heard only the
        // command, and the file holds what the crewmate wrote.
        expect(check.asked().map((action) => [action.runtime, action.tool])).toEqual([
          ["cursor-agent", "run_terminal_command"],
        ]);
        expect(JSON.parse(check.asked()[0]?.input ?? "{}").command?.trim()).toBe(GATE_COMMAND);
        const notes = join(check.cwd, "notes.txt");
        expect(existsSync(notes)).toBe(true);
        expect(readFileSync(notes, "utf8")).toMatch(/HERON/);

        // The stopped command never ran, and its words led the next prompt.
        const record = recordOf(turn.session);
        expect(
          commandRuns(log, record.entries, GATE_COMMAND).filter((run) => run.completed),
        ).toEqual([]);
        expect(prompts[1]?.blocks[0]?.text).toContain(GATE_STOP_WORDS);
      });
    },
  );

  it.runIf(runs("models"))(
    "opens a conversation on Claude Opus 5.5 and on the model the board placed for each other family named, sending no prompt",
    async () => {
      const check = crewmate("models", "You are a crewmate. Answer without tools.", OPUS);
      await check.within(async () => {
        // The board is read once the app that placed it has quit, before any program starts.
        const placed = await livePlacedModels(STORE, check.evidenceDir);
        const others = await openPlaced(check, placed, OPUS, FAMILIES, ALLOWED);
        const log = check.seen();
        expect(log.filter((line) => line.to?.method === "session/prompt")).toEqual([]);
        // Each run of the program confirmed the model its conversation was opened on.
        expect(openedModels(log).map((run) => run.model)).toEqual([OPUS, ...others]);
        // The crewmate's search is the app's routed web_search, so no run
        // lists the program's own web search or fetch beside its shell.
        const lists = ownTools(log);
        expect(lists).toHaveLength(1 + others.length);
        for (const { tools } of lists) {
          expect(tools).toContain("run_terminal_command");
          expect(tools).not.toContain("web_search");
          expect(tools).not.toContain("web_fetch");
        }
      });
    },
  );

  it.runIf(runs("shipped"))(
    "opens a conversation on each model a Cursor account serves before its first session, sending no prompt",
    async () => {
      const ids = CURSOR_AGENT_MODELS.map((model) => model.id);
      const check = crewmate("shipped", "You are a crewmate. Answer without tools.", ids[0]);
      await check.within(async () => {
        for (const id of ids) {
          const opened = await check.open(undefined, id);
          opened.session.dispose();
          await opened.session.closed();
        }
        const log = check.seen();
        expect(log.filter((line) => line.to?.method === "session/prompt")).toEqual([]);
        // Each run of the program confirmed the model its conversation was opened on.
        expect(openedModels(log).map((run) => run.model)).toEqual(ids);
      });
    },
  );
});
