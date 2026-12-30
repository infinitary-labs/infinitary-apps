import {
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import type { BashOutcome } from "../jobs/jobManager";
import { createEventBashTool } from "./bashTool";
import { fencedPiReadTools } from "./fencedTools";

/**
 * Pi's coding set as plain tool definitions for the DeepSeek Harness
 * session backend (`src/core/dsh/`). DSH has no pre-tool hook of its own, so
 * the app serves its coding tools through the session's MCP bridge
 * (`DshToolServer`) as bound tools, where the action gate, the person's hooks
 * and the edit notifications apply as they do on Pi (`dshSession.ts`).
 *
 * Pi stays behind this seam: the DSH session never imports Pi's SDK, only
 * these neutral `{name, label, description, parameters, execute}` objects.
 * Bash is the host's event-driven one, as on Pi (`createEventBashTool`): a
 * command longer than the host's short cap continues as a background job and
 * wakes the session when it exits.
 */

/** One coding tool the DSH bridge serves: Pi's definition, without Pi's types. */
export type DshCodingTool = {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  /** Runs one call; `callId` is the harness's id for it (the host's bash runner keys jobs on it). */
  execute(
    callId: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<{
    content: Array<
      { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
    >;
    isError?: boolean;
  }>;
};

/** Runs one bash call, as the host's job manager does (`PiSessionDeps.runBash`). */
export type DshBashRunner = (
  input: {
    ownerId: string;
    command: string;
    cwd: string;
    background?: boolean;
    shell?: import("../session/session").TaskShell;
    jobEnded?: (end: { jobId: string; exitCode: number | null; durationMs: number }) => void;
  },
  callId: string,
) => Promise<BashOutcome>;

type LooseTool = ToolDefinition<TSchema, unknown, unknown>;

const wrap = (tool: LooseTool): DshCodingTool => ({
  name: tool.name,
  label: tool.label,
  description: tool.description,
  parameters: tool.parameters,
  execute: async (callId, input, signal) => {
    const result = await tool.execute(
      callId,
      input as never,
      signal,
      undefined,
      undefined as never,
    );
    return {
      content: result.content.map((part) =>
        part.type === "text"
          ? { type: "text" as const, text: part.text }
          : { type: "image" as const, data: part.data, mimeType: part.mimeType },
      ),
      ...(result.isError ? { isError: true as const } : {}),
    };
  },
});

/**
 * The coding tools for one session at `cwd`: Pi's read, edit, write, grep,
 * find and ls, and the host's event-driven bash when a runner is given.
 * `fenced` keeps only the read-only ones that refuse a path outside `cwd`:
 * read, grep, find and ls, with no shell and no file change (an unsafe data
 * reader, `SessionSpec.fenced`).
 */
export function dshCodingTools(
  cwd: string,
  options: {
    runBash?: DshBashRunner;
    ownerId: string;
    fenced?: true;
    /** The task shell its bash carries (`SessionSpec.shell`), as Pi's event bash does. */
    shell?: import("../session/session").TaskShell;
    stoppable?: boolean;
  },
): DshCodingTool[] {
  if (options.fenced) {
    // Pi's own fenced reads: each path confined to the working copy.
    return fencedPiReadTools(cwd).map((tool) => wrap(tool as unknown as LooseTool));
  }
  const read = wrap(createReadToolDefinition(cwd) as unknown as LooseTool);
  const edit = wrap(createEditToolDefinition(cwd) as unknown as LooseTool);
  const write = wrap(createWriteToolDefinition(cwd) as unknown as LooseTool);
  const grep = wrap(createGrepToolDefinition(cwd) as unknown as LooseTool);
  const find = wrap(createFindToolDefinition(cwd) as unknown as LooseTool);
  const ls = wrap(createLsToolDefinition(cwd) as unknown as LooseTool);
  const tools = [read, edit, write, grep, find, ls];
  if (!options.runBash) return tools;
  const runBash = options.runBash;
  const bash = createEventBashTool(async (input, callId) => {
    return runBash(
      {
        ownerId: options.ownerId,
        command: input.command,
        cwd,
        ...(input.background !== undefined ? { background: input.background } : {}),
        ...(options.shell ? { shell: options.shell } : {}),
      },
      callId,
    );
  }, options.stoppable);
  return [...tools, wrap(bash)];
}
