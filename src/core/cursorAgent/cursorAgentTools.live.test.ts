import { describe, expect, it, vi } from "vitest";
import {
  commandRuns,
  liveCrewmate,
  liveCursorAccount,
  openedModels,
  ownTools,
  promptsOf,
} from "../../../tests/helpers/cursorAgentLiveCheck";
import { modelChoiceOf } from "../acp/acpReading";
import { hostEnv } from "../hostEnv";
import { crewmateResume, crewmateResumeToken } from "../orchestrator/crewSession";
import type { ModelSession, SessionEvent } from "../session/session";
import { readSession, sessionAssistantLines, sessionToolCalls } from "../storage/sessionReader";
import { defaultGrokProgram } from "./cursorAgentAuth";

/**
 * Intent: outside request #379, "use that cursor subscription for these
 * models" (Claude Opus 5.5, Gemini, GPT, GLM and Kimi), and its approved plan's crewmate backend: "the app's tools over
 * loopback MCP with a per-session key, allow-once permissions, cancel,
 * resume by a prefixed token, the app's own record", with "one opt-in live
 * test [that] spends one turn after asking". The installed Grok Build
 * program, signed in to Cursor by the app's own sign-in in a scratch store,
 * runs a crewmate's turn on the model named here, with the app's real
 * crewmate tool list, every tool answering through a stand-in so nothing
 * reaches the person's cards, tasks or project host. The session's
 * observer keeps what the program itself was sent and answered, which the
 * checks read (`tests/helpers/cursorAgentLiveCheck.ts`, whose own test runs
 * those readings, the account's guard, the evidence and the cleanup on a
 * scripted stand-in).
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
 *     app's tool and one shell command; `resume`: two short turns, the
 *     second in the conversation reopened by its token; `cancel`: one turn
 *     stopped early; `models`: no turn, a conversation opened on Claude
 *     Opus 5.5 and on each model of `INFINITARY_CURSOR_AGENT_LIVE_PLACED`,
 *     each run listing no web search or fetch of its own
 *   INFINITARY_CURSOR_AGENT_LIVE_PLACED    for `models`: the ids, joined by
 *     commas, of the models the Models board placed for the Gemini, GPT,
 *     GLM and Kimi families, one of each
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
const PLACED = (process.env.INFINITARY_CURSOR_AGENT_LIVE_PLACED ?? "")
  .split(",")
  .map((id) => id.trim())
  .filter((id) => id !== "");
const LIVE = STORE !== "";
// No turn runs without the model it must run on and no opening without the
// models placed, so nothing spends the plan on the program's own pick, and
// no check runs without a folder that keeps its trace.
const runs = (check: "turn" | "resume" | "cancel" | "models") =>
  LIVE &&
  EVIDENCE !== "" &&
  CHECK === check &&
  (check === "models" ? PLACED.length > 0 : MODEL !== "");

/** The Claude model the person named for their Cursor plan. */
const OPUS = "claude-opus-5-5";
/** The other families the person named, by the start of the names the program gives their models. */
const FAMILIES = ["Gemini", "GPT", "GLM", "Kimi"];

// A cold program start, its isolation check, a model choice and a turn with tool calls.
vi.setConfig({ testTimeout: 300_000 });

/**
 * A crewmate on the store's Cursor account and the installed program,
 * keeping its evidence as `name`. Each check makes every assertion inside
 * its `within`, so the result the evidence keeps is the test's own.
 */
function crewmate(name: string, instructions: string, model = MODEL) {
  return liveCrewmate({
    ...liveCursorAccount(STORE),
    program: defaultGrokProgram,
    model,
    instructions,
    evidence: { folder: EVIDENCE, name },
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
    expect(["turn", "resume", "cancel", "models"]).toContain(CHECK);
    expect(CHECK === "models" || MODEL !== "", "INFINITARY_CURSOR_AGENT_LIVE_MODEL").toBe(true);
    expect(CHECK !== "models" || PLACED.length > 0, "INFINITARY_CURSOR_AGENT_LIVE_PLACED").toBe(
      true,
    );
  });

  it.runIf(runs("turn"))(
    "runs a crewmate's turn on the named model with the app's tool and a shell command",
    async () => {
      const instructions =
        "You are a crewmate checking your tools. Keep every answer to one short line. The word for this check is HERON.";
      const check = crewmate("turn", instructions);
      await check.within(async () => {
        const turn = await check.open();
        await turn.session.prompt(
          'Call the tool note_progress once with the text "Live check", then run the shell command `echo "$HOME"` once. Then answer with the check\'s word only.',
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

        // Every permission the program asked was answered with its allow-once option.
        const asked = log.filter((line) => line.from?.method === "session/request_permission");
        expect(asked.length).toBeGreaterThan(0);
        for (const ask of asked) {
          const options = (ask.from?.params?.options ?? []) as {
            optionId: string;
            kind: string;
          }[];
          const once = options.find((option) => option.kind === "allow_once")?.optionId;
          const answer = log.find(
            (line) => line.pid === ask.pid && line.to?.id === ask.from?.id && !line.to?.method,
          )?.to;
          expect(once).toBeDefined();
          expect(answer?.result).toEqual({ outcome: { outcome: "selected", optionId: once } });
        }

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
        // result in the record is the person's home, which the account's
        // shell gives the commands the program runs in the account's folder.
        const [shell, ...others] = commandRuns(log, record.entries, 'echo "$HOME"');
        expect(others).toEqual([]);
        expect(shell?.completed).toBe(true);
        expect(shell?.result?.isError).toBe(false);
        expect(shell?.result?.lines).toContain(hostEnv().HOME);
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

  it.runIf(runs("models"))(
    "opens a conversation on Claude Opus 5.5 and on the model placed for each other family named, sending no prompt",
    async () => {
      const check = crewmate("models", "You are a crewmate. Answer without tools.", OPUS);
      await check.within(async () => {
        const first = await check.open();
        first.session.dispose();
        await first.session.closed();
        // What this sign-in offers, by the program's own answer opening the conversation.
        const seen = check.seen();
        const asked = seen.find((line) => line.to?.method === "session/new");
        const answer = seen.find(
          (line) =>
            line.pid === asked?.pid && line.from?.id === asked?.to?.id && !line.from?.method,
        );
        const offered = modelChoiceOf(answer?.from?.result).offered;
        const placed = PLACED.map((id) => offered.find((model) => model.id === id));
        const missing = PLACED.filter((_, at) => !placed[at]);
        if (missing.length > 0) throw new Error(`The plan offers no ${missing.join(", ")}.`);
        // One placed model of each family, by the start of the name the program gives it.
        expect(PLACED).toHaveLength(FAMILIES.length);
        expect(
          FAMILIES.map((family) => placed.filter((model) => model?.name.startsWith(family)).length),
        ).toEqual(FAMILIES.map(() => 1));
        for (const model of PLACED) {
          const opened = await check.open(undefined, model);
          opened.session.dispose();
          await opened.session.closed();
        }
        const log = check.seen();
        expect(log.filter((line) => line.to?.method === "session/prompt")).toEqual([]);
        // Each run of the program confirmed the model its conversation was opened on.
        expect(openedModels(log).map((run) => run.model)).toEqual([OPUS, ...PLACED]);
        // The crewmate's search is the app's routed web_search, so no run
        // lists the program's own web search or fetch beside its shell.
        const lists = ownTools(log);
        expect(lists).toHaveLength(1 + PLACED.length);
        for (const { tools } of lists) {
          expect(tools).toContain("run_terminal_command");
          expect(tools).not.toContain("web_search");
          expect(tools).not.toContain("web_fetch");
        }
      });
    },
  );
});
