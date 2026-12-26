import { createHash } from "node:crypto";
import { hostEnv } from "../hostEnv";
import type { Message, ToolResultMessage } from "../pi/vibeSeam";
import { resolveCommand } from "./acp-client";
import type { ParkedCall } from "./client-bridge";
import { debugLog } from "./debug";
import { readEnvVar } from "./env";
import { bridgeToolFromTitle } from "./mcp-bridge";
import {
  type AcpClientCapabilities,
  type AcpPermissionOutcome,
  type AcpPermissionRequest,
  CLIENT_METHODS,
} from "./protocol";
import { type BridgeToolDef, bridgeToolsFingerprint } from "./provider-tools";
import { formatDuration } from "./render";
import type {
  ConversationSyncState,
  SessionDecision,
  SessionDecisionReason,
  SessionDropReason,
  VibeProviderTurnOptions,
  WarmSession,
} from "./session-types";
import { stripAnsi } from "./vibe";

/**
 * Environment that decides *where* the agent starts from, not how it behaves.
 *
 * Deliberately not the whole environment: a warm session is already running,
 * and hashing every variable would rebuild it over changes that had their
 * effect at spawn time and cannot apply retroactively. These are the ones that
 * pick a different program or a different configuration for it.
 */
const LAUNCH_ENV_NAMES = [
  "PATH",
  "HOME",
  "XDG_CONFIG_HOME",
  "VIBE_HOME",
  // Selecting an agent profile at startup changes the worker's tools, so a
  // warm worker launched for another profile must not be reused.
  "VIBE_DEFAULT_AGENT",
  "VIBE_AGENT_PATHS",
] as const;

/**
 * Answer Vibe's approval request for one of this session's own bridge tools.
 *
 * A bridged call is not an action by itself: it becomes a Pi tool call, and Pi
 * applies its own approval, so asking here would ask twice. The poll tool only
 * reads a result Pi already produced. Both must also go through while a turn is
 * parked between Pi turns, when no Pi turn is active to decide; denying the poll
 * there made Vibe re-run the original call instead.
 */
export function approveBridgeTool(
  session: WarmSession,
  request: AcpPermissionRequest,
): AcpPermissionOutcome | undefined {
  if (!session.bridge || request?.sessionId !== session.sessionId) return undefined;
  const call = request.toolCall;
  const title =
    stripAnsi(call?.title ?? "").trim() ||
    (call?.toolCallId ? session.toolTitles.get(call.toolCallId) : undefined);
  if (!bridgeToolFromTitle(title, session.bridge.toolNames)) return undefined;
  const options = request.options ?? [];
  const allow =
    options.find((option) => option.kind === "allow_once") ??
    options.find(
      (option) => option.optionId === "allow_always" || option.optionId.startsWith("allow_session"),
    );
  if (!allow) return undefined;
  debugLog("bridge.approve", { tool: title });
  return { outcome: "selected", optionId: allow.optionId };
}

/** Pool key: one warm worker per Pi session within a workspace. */
export function sessionKey(cwd: string, sessionId?: string): string {
  return sessionId === undefined ? cwd : JSON.stringify([cwd, sessionId]);
}

/**
 * Fingerprint the delegation contract. Two turns with different client tools
 * need different sessions: capabilities are only negotiated at `initialize`.
 */
export function isClientMethodAdvertised(method: string, bridgeKey: string): boolean {
  const advertised = new Set(bridgeKey.split(","));
  if (method === CLIENT_METHODS.fsWriteTextFile) return advertised.has("write");
  if (
    method === CLIENT_METHODS.terminalCreate ||
    method === CLIENT_METHODS.terminalOutput ||
    method === CLIENT_METHODS.terminalWaitForExit ||
    method === CLIENT_METHODS.terminalKill ||
    method === CLIENT_METHODS.terminalRelease
  ) {
    return advertised.has("terminal");
  }
  return false;
}

export function describeBridge(
  capabilities: AcpClientCapabilities | undefined,
  bridgeTools?: readonly BridgeToolDef[],
): string {
  const parts: string[] = [];
  if (capabilities?.fs?.writeTextFile) parts.push("write");
  if (capabilities?.terminal) parts.push("terminal");
  if (bridgeTools && bridgeTools.length > 0) {
    parts.push(`mcp:${bridgeToolsFingerprint(bridgeTools)}`);
  }
  return parts.join(",");
}

/**
 * The environment the agent actually runs under.
 *
 * `AcpClient` spawns with `options.env ?? process.env`, so an omitted environment
 * means the bridge's own, not an empty one. Reading the option directly would
 * make those two spellings look like different launches.
 */
export function effectiveEnv(options: Pick<VibeProviderTurnOptions, "env">): NodeJS.ProcessEnv {
  return options.env ?? hostEnv();
}

/**
 * The client name announced at `initialize`, resolved the same way the agent's
 * environment is. It is negotiated once, so a different name is a different
 * client to the agent and cannot be re-announced on a running session.
 */
export function effectiveClientName(
  options: Pick<VibeProviderTurnOptions, "clientName" | "env">,
): string {
  return options.clientName ?? readEnvVar(effectiveEnv(options), "PI_VIBE_ACP_CLIENT_NAME") ?? "pi";
}

export function effectiveClientVersion(
  options: Pick<VibeProviderTurnOptions, "clientVersion">,
): string {
  return options.clientVersion ?? "unknown";
}

/**
 * Fingerprint how the agent would be launched: the program, its arguments, the
 * environment that decides which program and configuration resolve, and the
 * client identity negotiated at `initialize`.
 *
 * Two turns with the same transcript and tools but a different binary are still
 * two different agents, and a warm session started the wrong way cannot be
 * corrected after the fact — its `initialize` and `session/new` already ran
 * against the old launch.
 */
export function describeLaunch(
  options: Pick<
    VibeProviderTurnOptions,
    "command" | "args" | "env" | "clientName" | "clientVersion"
  >,
): string {
  const env = effectiveEnv(options);
  const profile = [
    resolveCommand(options.command),
    options.args ?? [],
    LAUNCH_ENV_NAMES.map((name) => readEnvVar(env, name) ?? null),
    effectiveClientName(options),
    effectiveClientVersion(options),
  ];
  return createHash("sha256").update(JSON.stringify(profile)).digest("hex");
}

/**
 * Pair parked calls with the Pi tool results that answer them.
 *
 * Matched by shadow `toolCallId`, which is what Pi's transcript carries and the
 * only thing tying a later turn back to the request Vibe is still waiting on.
 */
export function matchDeliveries(
  messages: readonly Message[],
  parks: ReadonlyMap<string, ParkedCall>,
): Array<{ call: ParkedCall; result: ToolResultMessage }> {
  if (parks.size === 0) return [];
  const deliveries: Array<{ call: ParkedCall; result: ToolResultMessage }> = [];
  for (const message of messages) {
    if (message.role !== "toolResult") continue;
    const call = parks.get(message.toolCallId);
    if (call) deliveries.push({ call, result: message });
  }
  return deliveries;
}

/**
 * Whether the warm session can continue this transcript.
 *
 * This is the reuse predicate, and the only one: `describeTranscriptChange`
 * below explains the reason a `false` produced, it never decides anything.
 *
 * Pi's system prompt is deliberately not part of the check. It reaches the
 * agent as prompt text, so a change can be delivered as an update inside the
 * same conversation (`renderInstructionsUpdatePrompt`) instead of rebuilding
 * the session and paying for the whole transcript again. Rebuilding on every
 * prompt change also dropped the agent's prompt cache, which outlives the
 * change by design.
 */
export function canContinueSession(session: WarmSession, messages: readonly Message[]): boolean {
  return describeTranscriptChange(session, messages) === undefined;
}

/**
 * Why the warm transcript cannot continue with these messages, or `undefined`
 * when it can.
 *
 * Each divergence gets its own wording: "rebuilt" alone does not tell anyone
 * whether the conversation was edited, retried, or merely expected to continue
 * a reply the agent never produced.
 */
export function describeTranscriptChange(
  session: WarmSession,
  messages: readonly Message[],
): string | undefined {
  return describeSyncChange(session.sync, messages);
}

export function describeSyncChange(
  sync: ConversationSyncState | undefined,
  messages: readonly Message[],
): string | undefined {
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  if (!sync) return "the session has no completed turn to continue";
  // Next turn must contain: previous inputs + previous assistant reply + >=1 new message.
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  if (messages.length <= sync.syncedInputCount + 1) return "no new message to send";

  const previousAssistant = messages[sync.syncedInputCount];
  if (previousAssistant?.role !== "assistant") {
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    return "the reply the agent produced is no longer in the transcript";
  }

  const prefixFingerprint = fingerprintMessages(messages.slice(0, sync.syncedInputCount));
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  if (prefixFingerprint !== sync.syncedInputFingerprint) return "an earlier message changed";

  const assistantFingerprint = fingerprintMessages([previousAssistant]);
  if (assistantFingerprint !== sync.syncedAssistantFingerprint) {
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    return "the last reply changed (edited or retried)";
  }
  return undefined;
}

/**
 * Name the reason a turn rebuilt its session instead of reusing one.
 *
 * This only reports the outcome of the selection above; it must never be used to
 * decide one. Inputs are fingerprints and flags, and its output is fixed text, so
 * nothing derived from the conversation or the environment can reach status output.
 */
export function describeRebuild(input: {
  current: WarmSession | undefined;
  bridgeChanged: boolean;
  launchChanged: boolean;
  /** Filled in when the warm transcript cannot continue the conversation. */
  divergence: string | undefined;
  priorDecision?: SessionDecision;
}): { reason: SessionDecisionReason; detail: string } {
  const { current } = input;
  if (input.bridgeChanged) {
    return {
      reason: "capabilities-changed",
      // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
      detail: "Pi's client tools changed, which is only negotiated at startup",
    };
  }
  if (input.launchChanged) {
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    return { reason: "launch-config-changed", detail: "the agent launch profile changed" };
  }
  if (current) {
    return {
      reason: "transcript-divergence",
      // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
      detail: input.divergence ?? "the warm session could not be continued",
    };
  }
  const prior = input.priorDecision;
  // Only an expiry event, not a later turn that rebuilt because of it.
  if (prior?.reason === "idle-expiry" && prior.sessionId === undefined) {
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    return { reason: "idle-expiry", detail: "the previous worker reached its idle limit" };
  }
  if (prior?.reason === "parked-expiry" && prior.sessionId === undefined) {
    return { reason: "parked-expiry", detail: PARKED_EXPIRY_DETAIL };
  }
  const priorDrop = prior?.dropped;
  return {
    reason: "cold-start",
    detail: priorDrop
      ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        `no warm session: the previous one closed after ${DROP_LABELS[priorDrop]}`
      : // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        "no warm session for this workspace",
  };
}

export const PARKED_EXPIRY_DETAIL =
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  "the previous worker closed while waiting for Pi to report a parked action";

const DROP_LABELS: Record<SessionDropReason, string> = {
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  cancelled: "the turn was cancelled",
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  timeout: "its prompt timed out",
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  error: "a turn failed",
};

const DECISION_LABELS: Record<SessionDecisionReason, string> = {
  resumed: "resumed",
  restored: "restored",
  reused: "reused",
  "instructions-updated": "reused",
  adopted: "adopted",
  "cold-start": "rebuilt",
  "transcript-divergence": "rebuilt",
  "capabilities-changed": "rebuilt",
  "launch-config-changed": "rebuilt",
  "idle-expiry": "rebuilt",
  "parked-expiry": "rebuilt",
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  "open-failed": "open failed",
  "abandoned-prompt": "rebuilt",
};

/**
 * One line for diagnostics: why the last turn kept or rebuilt its warm session.
 *
 * Everything it prints comes from the fixed reason vocabulary above — never a
 * prompt, a transcript message, an environment value, an agent error, or a
 * capability fingerprint, because status output ends up in bug reports.
 */
export function describeSessionDecision(decision: SessionDecision, now = Date.now()): string {
  const expired = decision.reason === "idle-expiry" || decision.reason === "parked-expiry";
  const label =
    expired && decision.sessionId === undefined ? "closed" : DECISION_LABELS[decision.reason];
  const parts = [label, decision.detail];
  const age = formatDuration(Math.max(0, now - decision.at));
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  if (age) parts.push(`${age} ago`);
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  if (decision.dropped) parts.push(`then closed after ${DROP_LABELS[decision.dropped]}`);
  return parts.filter(Boolean).join(" · ");
}

/**
 * Deterministic fingerprint of normalized conversation messages for
 * warm-session reuse.
 *
 * System messages are excluded: Pi's system prompt reaches the agent as prompt
 * text and may be re-stated inside a warm conversation, so changing it is not a
 * change to the transcript's identity. The conversation turns are.
 */
export function fingerprintText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function fingerprintMessages(messages: readonly Message[]): string {
  const hash = createHash("sha256");
  for (const message of messages) {
    if (message.role === "system") continue;
    hash.update(message.role);
    hash.update("\0");
    hash.update(extractMessageText(message));
    hash.update("\0\n");
  }
  return hash.digest("hex");
}

/** Render a full cold-start prompt from Pi's system prompt and conversation transcript. */
export function renderColdPrompt(
  systemPrompt: string | undefined,
  messages: readonly Message[],
): string {
  const conversation = messages.filter((message) => message.role !== "system");
  const sections: string[] = [];

  const trimmedSystem = systemPrompt?.trim();
  if (trimmedSystem) {
    sections.push(`<system_instructions>\n${trimmedSystem}\n</system_instructions>`);
  }

  const first = conversation[0];
  if (conversation.length === 1 && first?.role === "user") {
    sections.push(extractMessageText(first));
    return sections.join("\n\n");
  }

  if (conversation.length > 0) {
    const historyLines = conversation.map((message) => {
      const label =
        message.role === "user"
          ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
            "User"
          : message.role === "assistant"
            ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
              "Assistant"
            : // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
              `Tool (${message.toolName})`;
      return `${label}:\n${extractMessageText(message)}`;
    });
    sections.push(`<conversation>\n${historyLines.join("\n\n")}\n</conversation>`);
  }

  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  return sections.join("\n\n") || "Continue.";
}

/**
 * A delta prompt that also re-states Pi's system instructions.
 *
 * Rebuilding the session to deliver a changed system prompt replayed the whole
 * transcript: the agent's prompt cache outlives the change, and only the
 * instructions themselves are new. They are delivered where a cold prompt would
 * have put them, followed by the unseen messages.
 */
export function renderInstructionsUpdatePrompt(
  systemPrompt: string | undefined,
  messages: readonly Message[],
): string {
  const trimmed = systemPrompt?.trim();
  if (!trimmed) return renderDeltaPrompt(messages);
  return [
    "<system_instructions_update>",
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    "These instructions replace the <system_instructions> block sent when this conversation started. Everything else in the conversation still applies.",
    trimmed,
    "</system_instructions_update>",
    renderDeltaPrompt(messages),
  ].join("\n\n");
}

/** Render only the new messages appended since the last synced turn. */
export function renderDeltaPrompt(messages: readonly Message[]): string {
  const conversation = messages.filter((message) => message.role !== "system");
  const first = conversation[0];
  if (conversation.length === 1 && first?.role === "user") {
    const text = extractMessageText(first);
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    return text || "Continue.";
  }

  const lines = conversation.map((message) => {
    const label =
      message.role === "user"
        ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
          "User"
        : message.role === "assistant"
          ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
            "Assistant"
          : // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
            `Tool (${message.toolName})`;
    return `${label}:\n${extractMessageText(message)}`;
  });
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  return lines.join("\n\n") || "Continue.";
}

function extractMessageText(message: Message): string {
  if (message.role === "system") {
    return typeof message.content === "string"
      ? message.content
      : message.content
          .map((block) => (block.type === "text" ? block.text : ""))
          .filter(Boolean)
          .join("\n");
  }
  if (message.role === "user") {
    if (typeof message.content === "string") return message.content;
    return (
      message.content
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        .map((block) => (block.type === "text" ? block.text : "[image attached]"))
        .filter(Boolean)
        .join("\n")
    );
  }
  if (message.role === "assistant") {
    const parts: string[] = [];
    for (const block of message.content) {
      if (block.type === "text" && block.text) parts.push(block.text);
      else if (block.type === "toolCall") {
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        parts.push(`[tool call: ${block.name}(${JSON.stringify(block.arguments)})]`);
      }
    }
    return parts.join("\n");
  }
  // toolResult
  return (
    message.content
      // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
      .map((block) => (block.type === "text" ? block.text : "[image output]"))
      .filter(Boolean)
      .join("\n")
  );
}
