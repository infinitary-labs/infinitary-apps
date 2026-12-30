import {
  afterCall,
  afterWords,
  beforeCall,
  beforeWords,
  type CrewHooks,
  hookAction,
} from "../hooks/hookStep";
import { editedPaths, gateAction, piPass } from "../policy/actionKinds";
import { gateCall } from "../policy/gateCall";
import type { SessionSpec } from "../session/session";
import type { BoundTool, ToolOutput } from "../session/tools";

/**
 * Puts the crewmate's action gate, the person's hooks and the edit
 * notifications behind the DeepSeek Harness bridge's tool calls
 * (docs/action-gate.md, "Where each runtime asks"). DSH's own tools have no
 * pre-call hook, so the app serves its coding set (and the app's own tools)
 * through its MCP server as bound tools; each call is gated here exactly as a
 * Pi call is (`gatePiCalls`), by its bare name: the coding tools carry Pi's
 * names and arguments (`dshCodingTools`), and the app's own tools pass as the
 * app's.
 *
 * A refused call throws, which the tool server answers as an error result
 * carrying the gate's (or the hook's) words. A write or edit the gate lets
 * run is told to `spec.edits` before it runs. After a call the after-call
 * hooks run, and a hook that fails the result makes it an error carrying the
 * hook's words.
 */
export function gateDshTools(
  tools: readonly BoundTool[],
  options: {
    cwd: string;
    spec: Pick<SessionSpec, "approval" | "actionGate" | "hooks" | "edits">;
    /** The app's own tool names: the rest are the coding set. */
    appTools: ReadonlySet<string>;
    sessionId: () => string;
  },
): BoundTool[] {
  const { cwd, spec, appTools } = options;
  const hooks: CrewHooks | undefined = spec.hooks
    ? { ...spec.hooks, sessionId: options.sessionId }
    : undefined;
  return tools.map((tool) => {
    const gated: BoundTool = {
      ...tool,
      run: async (params, signal) => {
        const name = tool.name;
        const ran = await beforeCall(hooks, "dsh", cwd, name, params, {
          appTools,
          ...(signal ? { signal } : {}),
        });
        const action = gateAction("dsh", name, params, piPass(cwd, name, params, appTools));
        const verdict = await gateCall(
          spec.approval?.(),
          spec.actionGate,
          ran.stop ? { ...action, hook: hookAction(ran.stop.answer, ran.stop) } : action,
          signal,
        );
        if (!verdict.run) {
          const said = beforeWords(ran.notes);
          // i18n-exempt: a refusal served to the crewmate's model
          throw new Error(
            [verdict.text ?? "", said].filter(Boolean).join("\n") ||
              "The action gate refused this call.",
          );
        }
        if (action.pass === "edit")
          for (const path of editedPaths("dsh", cwd, name, params)) spec.edits?.(path);
        let output: ToolOutput;
        let failedText: string | undefined;
        try {
          output = await tool.run(params, signal);
        } catch (error) {
          failedText = error instanceof Error ? error.message : String(error);
          output = { text: failedText };
        }
        const after = await afterCall(hooks, "dsh", cwd, name, params, output, {
          appTools,
          ...(signal ? { signal } : {}),
        });
        const words = afterWords(after, ran.notes);
        if (!words) {
          if (failedText !== undefined) throw new Error(failedText);
          return output;
        }
        if (after.fail)
          void spec
            .actionGate?.({
              ...gateAction("dsh", name, params, piPass(cwd, name, params, appTools)),
              hook: hookAction("fail-result", after.fail),
            })
            .catch(() => {});
        const text = [output.text, words].filter(Boolean).join("\n");
        if (failedText !== undefined || after.fail) throw new Error(text);
        return { ...output, text };
      },
    };
    return gated;
  });
}
