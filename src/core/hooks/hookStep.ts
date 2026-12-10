import type { GateRuntime } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import { type HookRunContext, runHook } from "./hookRunner";
import { hookInput, matches, postAnswer, preAnswer, type WireCall, wireCall } from "./hookWire";

/**
 * The person's hooks at one crewmate call (docs/hooks.md, "Answers"): every
 * turned-on hook whose matcher covers the call runs at once, as Claude Code
 * runs them. Before a call, any stop wins over an ask, and an ask over
 * nothing; a hook that could not finish stops the call. After a call, any
 * block or unfinished hook fails its result, and each hook's added words
 * join it.
 */

/** What a crewmate's runtime needs to run its task's hooks at a call. */
export type CrewHooks = {
  /** The turned-on hooks now; none while Hooks is off. */
  runs: () => readonly HookRun[];
  /**
   * Why each covered call stops on this computer, when its hooks cannot run
   * here: it keeps no copy of this version, or it lacks the change.
   */
  missing?: () => string | undefined;
  context: Omit<HookRunContext, "signal" | "cwd">;
  sessionId: () => string;
  transcriptPath?: () => string | undefined;
};

export type HookStop = {
  answer: "deny" | "ask";
  /** The hook that stopped it, by its name; several are joined. */
  hook: string;
  words: string;
};

export type PreHooks = { stop?: HookStop; notes: string[] };
export type PostHooks = {
  fail?: { hook: string; words: string };
  context: string[];
  notes: string[];
};

const NONE: PreHooks = { notes: [] };

function covering(hooks: CrewHooks, event: HookRun["event"], tool: string): HookRun[] {
  return hooks.runs().filter((hook) => hook.event === event && matches(hook.matcher, tool));
}

/** Run the hooks before a call, on the call as Claude Code names it. */
export async function beforeCall(
  hooks: CrewHooks | undefined,
  runtime: GateRuntime,
  cwd: string,
  tool: string,
  input: unknown,
  options: { appTools?: ReadonlySet<string>; signal?: AbortSignal } = {},
): Promise<PreHooks> {
  if (!hooks) return NONE;
  const call = wireCall(runtime, cwd, tool, input, options.appTools);
  const run = covering(hooks, "PreToolUse", call.tool);
  if (run.length === 0) return NONE;
  const missing = hooks.missing?.();
  if (missing)
    return {
      stop: { answer: "deny", hook: run.map((hook) => hook.name).join(", "), words: missing },
      notes: [],
    };
  const answers = await Promise.all(
    run.map(async (hook) => ({
      hook,
      answer: preAnswer(
        await runHook(hook, wireInput(hooks, "PreToolUse", call, cwd), {
          ...hooks.context,
          cwd,
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      ),
    })),
  );
  const notes = answers.flatMap(({ hook, answer }) =>
    answer.kind === "note" ? [`${hook.name}: ${answer.words}`] : [],
  );
  const stops = answers.filter(({ answer }) => answer.kind === "deny" || answer.kind === "failed");
  const asks = answers.filter(({ answer }) => answer.kind === "ask");
  const chosen = stops.length > 0 ? stops : asks;
  if (chosen.length === 0) return { notes };
  return {
    stop: {
      answer: stops.length > 0 ? "deny" : "ask",
      hook: chosen.map(({ hook }) => hook.name).join(", "),
      words: chosen
        .map(({ hook, answer }) => `${hook.name}: ${"words" in answer ? answer.words : ""}`)
        .join("\n"),
    },
    notes,
  };
}

/** Run the hooks after a call, with what the call answered. */
export async function afterCall(
  hooks: CrewHooks | undefined,
  runtime: GateRuntime,
  cwd: string,
  tool: string,
  input: unknown,
  response: unknown,
  options: { appTools?: ReadonlySet<string>; signal?: AbortSignal } = {},
): Promise<PostHooks> {
  const none: PostHooks = { context: [], notes: [] };
  if (!hooks) return none;
  const call = wireCall(runtime, cwd, tool, input, options.appTools);
  const run = covering(hooks, "PostToolUse", call.tool);
  if (run.length === 0) return none;
  const missing = hooks.missing?.();
  if (missing)
    return {
      fail: { hook: run.map((hook) => hook.name).join(", "), words: missing },
      context: [],
      notes: [],
    };
  const answers = await Promise.all(
    run.map(async (hook) => ({
      hook,
      answer: postAnswer(
        await runHook(hook, wireInput(hooks, "PostToolUse", call, cwd, response), {
          ...hooks.context,
          cwd,
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      ),
    })),
  );
  const failed = answers.filter(
    ({ answer }) => answer.kind === "block" || answer.kind === "failed",
  );
  const context = answers.flatMap(({ answer }) =>
    answer.kind === "context"
      ? [answer.words]
      : "context" in answer && answer.context
        ? [answer.context]
        : [],
  );
  const notes = answers.flatMap(({ hook, answer }) =>
    answer.kind === "note" ? [`${hook.name}: ${answer.words}`] : [],
  );
  return {
    ...(failed.length > 0
      ? {
          fail: {
            hook: failed.map(({ hook }) => hook.name).join(", "),
            words: failed
              .map(({ hook, answer }) => `${hook.name}: ${"words" in answer ? answer.words : ""}`)
              .join("\n"),
          },
        }
      : {}),
    context,
    notes,
  };
}

function wireInput(
  hooks: CrewHooks,
  event: HookRun["event"],
  call: WireCall,
  cwd: string,
  response?: unknown,
): Record<string, unknown> {
  const transcriptPath = hooks.transcriptPath?.();
  return hookInput({
    event,
    call,
    cwd,
    sessionId: hooks.sessionId(),
    ...(transcriptPath ? { transcriptPath } : {}),
    ...(event === "PostToolUse" ? { response } : {}),
  });
}

/** The words a crewmate's result carries after a call whose hook failed it or added words. */
export function afterWords(after: PostHooks): string | undefined {
  const lines: string[] = [];
  // i18n-exempt: served to the crewmate's model, never shown
  if (after.fail)
    lines.push(
      `A hook the captain turned on failed this call's result after it ran, so treat the call as failed: ${after.fail.words}`,
    );
  // i18n-exempt: served to the crewmate's model, never shown
  for (const words of after.context) lines.push(`A hook added: ${words}`);
  // i18n-exempt: served to the crewmate's model, never shown
  for (const note of after.notes) lines.push(`A hook said: ${note}`);
  return lines.length > 0 ? lines.join("\n") : undefined;
}
