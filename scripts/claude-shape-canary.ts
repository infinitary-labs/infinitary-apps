/**
 * The canary for how Infinitary launches Claude (docs/claude-client.md,
 * "The launch-shape canary"). THIS USES THE PERSON'S REAL CLAUDE LOGIN: it
 * runs the app's own Claude seat session, with the app's own launch shape,
 * on this computer's default login, and sends one real request that is
 * billed to that subscription.
 *
 * It exists to answer one question the app cannot answer from inside: does
 * the provider accept a login that works in plain `claude -p` when the
 * request is made the way Infinitary makes it - entrypoint `infinitary`, no
 * settings source, a custom system prompt, the app's tools served in
 * process, every permission bypassed? It prints what the provider said and
 * what the app would record: the HTTP status, the typed error, the request
 * id, the client's version and the session id.
 *
 * It is never run by a test, a check, a script or a workflow. The CLI
 * (`scripts/canary-claude-shape.ts`) loads this module through the Vite
 * module runner and refuses to start without the person's explicit flag.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { accessFlagSettings, readClaudeAccess } from "../src/core/claude/claudeAccess.ts";
import { locateClaudeExecutable } from "../src/core/claude/claudeCli.ts";
import { claudeSessionOptions } from "../src/core/claude/claudeSessionOptions.ts";
import { defaultClaudeConfigDir } from "../src/core/claude/claudeQuota.ts";
import { createClaudeSessionFactory } from "../src/core/claude/session.ts";
import { hostEnv } from "../src/core/hostEnv.ts";
import { appPathsFor } from "../src/core/paths.ts";
import type { ModelSession, SessionEvent } from "../src/core/session/session.ts";
import { boundTool } from "../src/core/session/tools.ts";
import { SessionRecordStore } from "../src/core/storage/sessionRecordStore.ts";
import type { CutOffEvidence } from "../src/shared/authFailure.ts";
import { seatSpec } from "../tests/helpers/seatSession.ts";

/** The words sent: the smallest request that still carries the whole launch shape. */
export const CANARY_PROMPT = "say ok";
/** A small model: the shape is the question, not the model. */
export const CANARY_DEFAULT_MODEL = "claude-haiku-5-5";

export type CanaryReport = {
  client: string;
  /** The launch shape the app handed the client, read off the options it builds. */
  shape: Record<string, string>;
  model: string;
  outcome: "clean" | "failed";
  said?: string;
  failure?: { error: string; class?: string; evidence?: CutOffEvidence };
  sessionId: string;
};

function shapeOf(options: ReturnType<typeof claudeSessionOptions>): Record<string, string> {
  const env = (options.env ?? {}) as Record<string, string | undefined>;
  const servers = Object.keys((options.mcpServers ?? {}) as Record<string, unknown>);
  return {
    entrypoint: env.CLAUDE_CODE_ENTRYPOINT ?? "(unset)",
    settingSources: JSON.stringify(options.settingSources ?? "(default)"),
    strictMcpConfig: String(options.strictMcpConfig ?? false),
    permissionMode: String(options.permissionMode ?? "(default)"),
    systemPrompt: Array.isArray(options.systemPrompt) ? "custom (static prefix + boundary)" : typeof options.systemPrompt === "string" ? "custom (string)" : "preset",
    tools: servers.length > 0 ? `in-process server ${servers.join(", ")}` : "none",
    baseUrlSet: String(Boolean(env.ANTHROPIC_BASE_URL)),
  };
}

/** Send one real request the way the app does and report what came back. */
export async function runCanary(options: { model?: string } = {}): Promise<CanaryReport> {
  const model = options.model ?? CANARY_DEFAULT_MODEL;
  const env = hostEnv();
  const found = locateClaudeExecutable(env);
  if (!found) throw new Error("No Claude client found: install Claude Code first.");
  // Everything the app itself writes lands in a throwaway folder; only the client's own transcript is the person's.
  const scratch = mkdtempSync(join(tmpdir(), "infinitary-canary-"));
  const cwd = join(scratch, "firstmate", "home");
  mkdirSync(cwd, { recursive: true });
  const claudeDir = appPathsFor(scratch).firstmateClaudeDir;
  const store = new SessionRecordStore(claudeDir);
  const upkeep = new Set<(now: number) => void>();
  const tool = boundTool({
    name: "echo_ok",
    label: "Echo ok",
    description: "Returns the word ok. The canary never needs it.",
    parameters: Type.Object({}),
    run: () => ({ text: "ok" }),
  });
  const spec = seatSpec({
    cwd,
    sessionsDir: join(scratch, "firstmate", "sessions"),
    claudeDir,
    binding: { backend: "claude", accountId: "canary" },
    model: { provider: "anthropic-claude", id: model },
    tools: [tool],
    instructions: { text: "Answer in one line.", sha: "sha-canary" },
  });
  const shape = shapeOf(
    claudeSessionOptions({
      spec,
      env,
      executable: found.path,
      stderr: () => {},
      attachment: { session: { sessionId: "canary-shape-only" }, model },
    }),
  );
  const factory = createClaudeSessionFactory({
    configDir: defaultClaudeConfigDir(),
    records: () => store,
    clock: {
      now: () => Date.now(),
      register: (_name, _period, tick) => {
        upkeep.add(tick);
        return () => upkeep.delete(tick);
      },
    },
    log: (line) => console.error(`[claude] ${line}`),
    env: () => env,
    accessSettings: async () => accessFlagSettings(await readClaudeAccess()),
  });
  let session: ModelSession | undefined;
  try {
    session = await factory.open(spec);
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.prompt(CANARY_PROMPT);
    const failed = events.find((event) => event.type === "turn_failed") as
      | { error?: string; cutOff?: { class: string; evidence?: CutOffEvidence } }
      | undefined;
    const closed = [...events].reverse().find((event) => event.type === "turn_closed") as
      | { text?: string }
      | undefined;
    return {
      client: `${found.path} (${found.source})`,
      shape,
      model,
      outcome: failed ? "failed" : "clean",
      ...(closed?.text ? { said: closed.text } : {}),
      ...(failed
        ? {
            failure: {
              error: failed.error ?? "",
              ...(failed.cutOff ? { class: failed.cutOff.class } : {}),
              ...(failed.cutOff?.evidence ? { evidence: failed.cutOff.evidence } : {}),
            },
          }
        : {}),
      sessionId: session.sessionId,
    };
  } finally {
    if (session) {
      await session.abort("The canary has ended.").catch(() => {});
      session.dispose();
      await session.closed();
    }
    await store.flushed();
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The report as the lines the command prints. */
export function describeCanary(report: CanaryReport): string {
  const lines = [
    `client:        ${report.client}`,
    `model:         ${report.model}`,
    ...Object.entries(report.shape).map(([key, value]) => `shape.${key.padEnd(14)}${value}`),
    `sent:          "${CANARY_PROMPT}"`,
  ];
  if (report.outcome === "clean") {
    lines.push("status:        the turn ended without a failure", `said:          ${report.said ?? "(nothing)"}`);
  } else {
    const evidence = report.failure?.evidence;
    lines.push(
      `status:        FAILED${evidence?.status !== undefined ? ` (HTTP ${evidence.status})` : ""}${report.failure?.class ? `, classed ${report.failure.class}` : ""}`,
      `typed error:   ${evidence?.error ?? "(none)"}`,
      `request id:    ${evidence?.requestId ?? "(none)"}`,
      `client:        ${evidence?.clientVersion ?? "(unknown version)"}`,
      `said:          ${report.failure?.error || "(nothing)"}`,
    );
  }
  lines.push(`session id:    ${report.sessionId}`);
  return lines.join("\n");
}
