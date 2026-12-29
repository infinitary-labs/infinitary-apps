import type { GateRuntime } from "@shared/actionGate";
import { mergeEffectOf, settleEffectOf } from "@shared/cardActionEffects";
import type { HookRun } from "@shared/hooks";
import { appTool } from "../axi/appToolWords";
import { gateAction } from "../policy/actionKinds";
import type { SessionBinding, SessionSpec } from "../session/session";
import {
  type BoundTool,
  type CrewmateToolDelegate,
  callWithSignal,
  type DeclaredCardInput,
  type ServedToolDelegate,
} from "../session/tools";
import type { ReportDeclaration } from "../tasks/taskTurns";
import { runHook } from "./hookRunner";
import { hookAction } from "./hookStep";
import { stopAnswer, stopInput } from "./hookWire";

/**
 * The hooks before a crewmate finishes (docs/hooks.md, "Before a crewmate
 * finishes"): Claude Code's `Stop` hooks, run on the crewmate's computer
 * before a finished report, a hand-off to review or an outcome card leaves
 * it. A refusal keeps the step back and gives the crewmate the hook's words;
 * a report of a blocker, a question card and a progress note never run one,
 * so a check that keeps failing never traps a crewmate.
 */

/**
 * Whether a report finishes work or hands it to review, so its Stop hooks
 * run first. A report that names what it waits on is a blocker and passes,
 * unless it also says the work is finished or records a passing live proof,
 * which goes to its reader. A reviewer's verdict delivers no work of its
 * own, and a plan, request or effect record alone is no report.
 */
export function reportFinishes(declared: ReportDeclaration | undefined): boolean {
  const { validation, finishes, ...rest } = declared ?? {};
  if (finishes) return true;
  if (validation?.kind === "review") return false;
  if (rest.finished === true) return true;
  if (validation?.kind === "run") {
    if (validation.verdict === "go") return true;
  } else if (validation && Object.values(rest).every((value) => value === undefined)) return false;
  return !(rest.checkBack || rest.wait || rest.stop || rest.waitsOn?.length || rest.workWait);
}

/**
 * Whether a card shows an outcome, so its Stop hooks run first: a merge card
 * or a story always; a card that settles the task, or one with nothing to
 * answer, unless it asks a question, is a progress line or hands over the
 * browser.
 */
export function cardFinishes(
  card: Pick<
    DeclaredCardInput,
    "actions" | "presentationRevision" | "asking" | "interim" | "browserHandoff"
  >,
): boolean {
  if (card.presentationRevision !== undefined) return true;
  if (card.actions.some((action) => mergeEffectOf(action))) return true;
  if (card.asking || card.interim || card.browserHandoff) return false;
  return card.actions.length === 0 || card.actions.some((action) => settleEffectOf(action));
}

export const finishRuns = (runs: readonly HookRun[]): HookRun[] =>
  runs.filter((hook) => hook.event === "Stop");

/** The tools whose calls `checkBeforeFinish` may hold for a hook. */
const FINISHING_TOOLS: ReadonlySet<string> = new Set(["report", "emit_card", "show_merge_card"]);

/** The bound tools, those that finish work marked to wait for its Stop hooks while one is on. */
export function waitForFinishHooks<Tool extends BoundTool>(
  tools: readonly Tool[],
  hooks: SessionSpec["hooks"],
): Tool[] {
  return tools.map((tool) =>
    hooks && FINISHING_TOOLS.has(tool.name)
      ? { ...tool, waits: () => finishRuns(hooks.runs()).length > 0 }
      : tool,
  );
}

type FinishAt = {
  hooks?: SessionSpec["hooks"];
  cwd: string;
  backend: SessionBinding["backend"];
  ask?: SessionSpec["actionGate"];
};

/** The delegate with its Stop hooks run before each step that finishes work. */
export function checkBeforeFinish(
  delegate: CrewmateToolDelegate,
  at: FinishAt,
): ServedToolDelegate {
  const { hooks } = at;
  if (!hooks) return delegate;
  const runtime: GateRuntime = at.backend;
  /** The last step a hook read was refused, which the next one's input says (`stop_hook_active`). */
  let refusedBefore = false;
  /** The longest time limit among the hooks the last step was stopped under, told once so the next try waits long enough. */
  let stoppedUnder: number | undefined;

  /** Runs the hooks on one step: throws their refusal, or answers the words of those that let it go on. */
  const check = async (
    tool: string,
    step: unknown,
    report: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> => {
    // Every organization's hook runs here, those Claude's client holds too:
    // the client runs its own at a turn's end, never before a report or card.
    const run = finishRuns(hooks.runs());
    if (run.length === 0) return undefined;
    if (stoppedUnder !== undefined) {
      const seconds = stoppedUnder;
      stoppedUnder = undefined;
      // i18n-exempt: served to the crewmate's model, never shown
      throw new Error(
        `Nothing was sent, this time or the last: your last call was stopped while a Stop hook still ran. The hook may take up to ${seconds} seconds. Make the call again and let it run that long: give its shell command a longer time limit, or run it in the background and wait for its answer.`,
      );
    }
    const session = hooks.session?.();
    const transcriptPath = runtime === "claude" ? session?.recordPath() : undefined;
    const input = stopInput({
      cwd: at.cwd,
      sessionId: session?.sessionId ?? "",
      ...(transcriptPath ? { transcriptPath } : {}),
      repeat: refusedBefore,
      ...(report !== undefined ? { report } : {}),
    });
    const context = { ...hooks.context, cwd: at.cwd, ...(signal ? { signal } : {}) };
    const answersOf = (set: readonly HookRun[]) =>
      Promise.all(
        set.map(async (hook) => ({
          hook,
          answer: stopAnswer(await runHook(hook, input, context)),
        })),
      );
    const organization = await answersOf(run.filter((hook) => hook.organization));
    const answers = organization.some(({ answer }) => answer.kind === "refuse")
      ? organization
      : [...organization, ...(await answersOf(run.filter((hook) => !hook.organization)))];
    // Its caller is gone, so nobody would read a refusal, and a step that left
    // now would reach the captain with its turn already over.
    if (signal?.aborted) {
      stoppedUnder = Math.max(...run.map((hook) => hook.timeout));
      // i18n-exempt: served to the crewmate's model, never shown
      throw new Error("Nothing was sent: the call was stopped before its Stop hook ended.");
    }
    const lines = (kind: "refuse" | "note") =>
      answers.flatMap(({ hook, answer }) =>
        answer.kind === kind ? [{ hook: hook.name, line: `${hook.name}: ${answer.words}` }] : [],
      );
    const refused = lines("refuse");
    refusedBefore = refused.length > 0;
    if (refused.length === 0) {
      const notes = lines("note");
      // i18n-exempt: served to the crewmate's model, never shown
      return notes.length > 0
        ? notes.map(({ line }) => `A Stop hook said: ${line}`).join("\n")
        : undefined;
    }
    const words = refused.map(({ line }) => line).join("\n");
    // The home keeps the refusal on the task's timeline; the step is held whatever it answers.
    void at
      .ask?.({
        ...gateAction(runtime, tool, step, undefined),
        hook: hookAction("deny", {
          hook: refused.map(({ hook }) => hook).join(", "),
          words,
        }),
      })
      .catch(() => undefined);
    // i18n-exempt: served to the crewmate's model, never shown
    throw new Error(
      `Nothing was sent. ${
        answers === organization
          ? "A Stop hook the captain's organization set"
          : "A Stop hook the captain turned on"
      } refused this step before it left: ${words}\nFix what it says, then make the same call again: the hook runs again each time. If you cannot fix it, report the blocker with ${appTool("report")} and what it waits on (work_wait, waits_on, waiting_on_captain or check_back), or ask the captain on a card with asking: those never run this hook.`,
    );
  };

  const { onReport, onCard, onShowMergeCard } = delegate;
  return {
    ...delegate,
    ...(onReport
      ? {
          onReport: async (text, summary, declared, signal) => {
            const said = reportFinishes(declared)
              ? await check("report", { text, ...(summary ? { summary } : {}) }, text, signal)
              : undefined;
            const answer = await callWithSignal(onReport, [text, summary, declared], signal);
            return said ? `${answer}\n${said}` : answer;
          },
        }
      : {}),
    ...(onCard
      ? {
          onCard: async (card, signal) => {
            const said = cardFinishes(card)
              ? await check("emit_card", { title: card.title, id: card.id }, undefined, signal)
              : undefined;
            const shown = await callWithSignal(onCard, [card], signal);
            if (!said) return shown;
            if (typeof shown === "object") return { mutation: shown, note: said };
            return shown ? { shown, line: said } : shown;
          },
        }
      : {}),
    ...(onShowMergeCard
      ? {
          onShowMergeCard: async (input, signal) => {
            const said = await check("show_merge_card", { id: input.card.id }, undefined, signal);
            const answer = await callWithSignal(onShowMergeCard, [input], signal);
            return said ? `${answer}\n${said}` : answer;
          },
        }
      : {}),
  };
}
