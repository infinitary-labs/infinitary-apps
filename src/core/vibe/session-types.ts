import type { AssistantMessage, Message } from "../pi/vibeSeam";
import type { VibeAttestation } from "./account";
import type { AcpClient } from "./acp-client";
import type { ParkedCall, TerminalRegistry } from "./client-bridge";
import type { Disclosure } from "./disclosures";
import type { VibeCommandNames } from "./invocations";
import type { PiMcpBridgeHandle } from "./mcp-bridge";
import type {
  AcpClientCapabilities,
  AcpConfigOption,
  AcpPermissionOutcome,
  AcpPermissionRequest,
  AcpPromptResult,
  AcpSessionMode,
  AcpSessionUpdate,
  AcpUsage,
} from "./protocol";
import type { BridgeToolDef } from "./provider-tools";
import { VibeAcpError, type VibeDoctorResult, type VibePermission } from "./vibe";
import type { StagedVibeHome } from "./vibe-home";

export interface ConversationSyncState {
  /** SHA-256 of the system instructions sent, so persistence holds no prompt text. */
  systemPromptFingerprint: string;
  syncedInputCount: number;
  syncedInputFingerprint: string;
  syncedAssistantFingerprint: string;
}

export interface PersistedVibeSession {
  version: 1;
  sessionId: string;
  cwd: string;
  sync: ConversationSyncState;
  bridgeKey: string;
  launchKey: string;
  /** Attested account/workspace scope fingerprint at the time this sync point was saved. */
  scopeKey?: string;
}

export type PersistedVibeSessionRecord = PersistedVibeSession | { version: 1; cleared: true };

/** Validate a custom entry from Pi before trusting it as a resume target. */
export function parsePersistedVibeSession(data: unknown): PersistedVibeSession | undefined {
  if (!data || typeof data !== "object") return undefined;
  const value = data as Record<string, unknown>;
  if (value.version !== 1) return undefined;
  const sessionId = value.sessionId;
  const cwd = value.cwd;
  const bridgeKey = value.bridgeKey;
  const launchKey = value.launchKey;
  const sync = value.sync;
  if (
    typeof sessionId !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(sessionId) ||
    typeof cwd !== "string" ||
    cwd.length === 0 ||
    cwd.length > 4096 ||
    typeof bridgeKey !== "string" ||
    bridgeKey.length > 256 ||
    typeof launchKey !== "string" ||
    !/^[0-9a-f]{64}$/.test(launchKey) ||
    !sync ||
    typeof sync !== "object"
  ) {
    return undefined;
  }
  const state = sync as Record<string, unknown>;
  if (
    typeof state.systemPromptFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(state.systemPromptFingerprint) ||
    typeof state.syncedInputFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(state.syncedInputFingerprint) ||
    typeof state.syncedAssistantFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(state.syncedAssistantFingerprint) ||
    !Number.isSafeInteger(state.syncedInputCount) ||
    (state.syncedInputCount as number) < 0
  ) {
    return undefined;
  }
  const scopeKey =
    typeof value.scopeKey === "string" && value.scopeKey.length > 0 && value.scopeKey.length <= 1024
      ? value.scopeKey
      : undefined;
  return {
    version: 1,
    sessionId,
    cwd,
    sync: {
      systemPromptFingerprint: state.systemPromptFingerprint,
      syncedInputCount: state.syncedInputCount as number,
      syncedInputFingerprint: state.syncedInputFingerprint,
      syncedAssistantFingerprint: state.syncedAssistantFingerprint,
    },
    bridgeKey,
    launchKey,
    ...(scopeKey ? { scopeKey } : {}),
  };
}

export interface VibeProviderTurnOptions {
  cwd: string;
  /** Pi session this turn belongs to; keeps concurrent sessions in one workspace apart. */
  sessionId?: string;
  messages: readonly Message[];
  systemPrompt?: string;
  model: string;
  /** Model's context window in tokens, used to raise Vibe's auto_compact_threshold. */
  contextWindow?: number;
  thinking?: string;
  mode?: string;
  permission: VibePermission;
  /**
   * Client tools to delegate to Pi. Derived from the Pi tools actually present,
   * so an agent never hands us work this session cannot execute.
   */
  capabilities?: AcpClientCapabilities;
  /** Active Pi tools exposed to Vibe through the loopback MCP bridge. */
  bridgeTools?: readonly BridgeToolDef[];
  timeoutMs?: number;
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  clientName?: string;
  clientVersion?: string;
  signal?: AbortSignal;
  abortGraceMs?: number;
  confirm?: (request: { title: string; message: string }) => Promise<boolean>;
  onTextDelta?: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
  onToolActivity?: (title: string) => void;
  /**
   * Called while the agent is silent, so a caller can show that time is passing.
   * A turn that stops talking is indistinguishable from a hung process, and the
   * only deadline is minutes away, so silence has to be reported.
   */
  onIdle?: (silentMs: number) => void;
  /** Called for lossy behaviors detected while building or answering this turn. */
  onDisclosure?: (disclosure: Disclosure) => void;
  /** How long a silence lasts before `onIdle` fires. Defaults to 10s. */
  idleReportMs?: number;
  /**
   * How long a parked action may wait on Pi before it is failed and the worker
   * dropped. Defaults to `PARKED_CALL_TIMEOUT_MS`; 0 disables the deadline.
   */
  parkedCallMs?: number;
}

export interface VibeProviderTurnResult {
  sessionId: string;
  stopReason: string;
  cancelled: boolean;
  reusedSession: boolean;
  text: string;
  thinking: string;
  /**
   * This turn's share of Vibe's session-cumulative counters.
   *
   * Reported for diagnostics and tests only. Pi's meter deliberately does not
   * take it: ACP reports combined occupancy across Vibe's own model and tool
   * calls, so charging it to one Pi turn would overstate what Pi can see.
   */
  usageDelta?: AcpUsage;
  /** Vibe's latest context occupancy for this turn, not model-call spend. */
  contextTokens?: number;
  cumulativeUsage?: AcpUsage;
  applied: { mode?: string; model?: string; thinking?: string };
  /**
   * Actions this session asked Pi to perform. When present the turn yields no
   * answer: Pi runs them and its tool results resume the same Vibe turn.
   */
  parks?: ParkedCall[];
  commitSync: (assistantMessage: AssistantMessage) => void | Promise<void>;
}

export interface WarmSessionInfo {
  sessionId: string;
  cwd: string;
  applied: { mode?: string; model?: string; thinking?: string };
  cumulativeUsage?: AcpUsage;
}

/**
 * Why a turn kept the warm session it found, or rebuilt it.
 *
 * A rebuild costs a handshake (spawn, `initialize`, `session/new`) and loses the
 * agent's prompt cache, so the reason it happened is worth keeping: the status
 * bar is overwritten by the next update and the agent's frames are gone once
 * consumed.
 *
 * This is a report about a decision the session code already made. It never
 * drives one: the reuse predicate and the rebuild rule below are the existing
 * ones, unchanged.
 */
export type SessionDecisionReason =
  /** Pi's tool results resumed a turn that was parked on a delegated action. */
  | "resumed"
  /** A closed worker's persisted Vibe session was loaded again. */
  | "restored"
  /** The transcript continued the warm conversation; only the delta was sent. */
  | "reused"
  /** Pi's system prompt changed; the new instructions rode along with the delta. */
  | "instructions-updated"
  /** A prewarmed agent that had never been prompted was adopted as-is. */
  | "adopted"
  /** Nothing was warm for this workspace, so the agent had to be opened. */
  | "cold-start"
  /** Warm session, but the conversation no longer continues it. */
  | "transcript-divergence"
  /** Pi's client tool set changed, which can only be negotiated at `initialize`. */
  | "capabilities-changed"
  /** A parked turn was cancelled because Pi never reported its action's result. */
  | "abandoned-prompt"
  /** The worker was launched with a different profile. */
  | "launch-config-changed"
  /** The idle reaper closed the previous worker. */
  | "idle-expiry"
  /** Pi did not report a delegated action before the parked deadline. */
  | "parked-expiry"
  /** The new ACP session failed to open. */
  | "open-failed";

/** Why a turn's warm session was closed at the end of that turn. */
export type SessionDropReason = "cancelled" | "timeout" | "error";

export interface SessionDecision {
  reason: SessionDecisionReason;
  /**
   * One line of fixed diagnostic text. Never a prompt, a transcript message, an
   * environment value, an agent error, or a capability fingerprint: `/vibe`
   * output ends up in bug reports.
   */
  detail: string;
  /** True when the turn continued a conversation the agent already had. */
  reused: boolean;
  /** Epoch ms when the decision was made. */
  at: number;
  /** The ACP session this turn used, absent if none opened. */
  sessionId?: string;
  /** Set when this turn's session was closed afterwards, which the next turn inherits. */
  dropped?: SessionDropReason;
}

export interface ActiveTurnCallbacks {
  onUpdate: (update: AcpSessionUpdate) => void;
  onPermission: (request: AcpPermissionRequest) => Promise<AcpPermissionOutcome>;
}

export interface WarmSession {
  client: AcpClient;
  /** The account Vibe home handle this worker runs against; it persists after close. */
  stagedHome: StagedVibeHome;
  /** Pool key: cwd, or [cwd, Pi session id] when Pi supplied one. */
  key: string;
  sessionId: string;
  cwd: string;
  closeSupported: boolean;
  authMethodCount: number;
  configOptions: AcpConfigOption[];
  /** Live registry command and user-skill names from `available_commands_update`. */
  commandNames?: VibeCommandNames;
  /** Identity and options captured at initialize/session-new for `/vibe`. */
  doctor: VibeDoctorResult;
  /** Last attested account/workspace/budget state for this worker. */
  attestation?: VibeAttestation;
  modes: AcpSessionMode[];
  /** Model, mode, and thinking levels currently applied on this session. */
  applied: { mode?: string; model?: string; thinking?: string };
  cumulativeUsage?: AcpUsage;
  sync?: ConversationSyncState;
  active?: ActiveTurnCallbacks;
  /** Session updates that arrived while a prompt was parked between Pi turns. */
  bufferedUpdates: AcpSessionUpdate[];
  /**
   * Tool titles by ACP tool call, for the whole session. A permission request
   * may carry only the id, and one can arrive while no Pi turn is active.
   */
  toolTitles: Map<string, string>;
  /** Loopback MCP server exposing Pi tools to this Vibe session. */
  bridge?: PiMcpBridgeHandle;
  /** Fingerprint of the client tools this session was created with. */
  bridgeKey: string;
  /**
   * Fingerprint of how this agent was started. A warm session is a running
   * process: only a turn that would have spawned the same one may adopt it.
   */
  launchKey: string;
  terminals: TerminalRegistry;
  /** Shadow calls Pi has been asked to run and has not reported on yet. */
  parks: Map<string, ParkedCall>;
  /** Client-tool requests that arrived and still need a Pi tool call. */
  parkQueue: ParkedCall[];
  /** Resolvers waiting for the next park, so a turn can stop waiting on the agent. */
  parkWaiters: Array<() => void>;
  /**
   * The `session/prompt` request currently in flight, if any. It outlives a Pi
   * turn: a park ends that turn while Vibe is still working, and the tool result
   * arrives on a later one.
   */
  pending?: { abort: AbortController; settled: Promise<SettledPrompt> };
  /** When the agent last reported anything, so silence can be named. */
  lastUpdateAt: number;
  /** What it was last doing, for the same reason. */
  lastStage?: string;
  /** Reaper that closes a worker nothing is going to prompt. */
  idleReap?: NodeJS.Timeout;
  /** Deadline for parked calls waiting on Pi, separate from the prompt's clock. */
  parkedTimer?: NodeJS.Timeout;
  /** Terminal failure if the parked deadline elapsed while collecting actions. */
  parkedExpiry?: Error;
  /** This turn's parked deadline, so the deadline follows the caller's setting. */
  parkedCallMs?: number;
  /** Resumes the prompt's own inactivity deadline once Pi has answered. */
  resumePromptInactivity?: () => void;
}

/** A closed worker whose persisted Vibe session can be loaded again. */
export interface ResumableSession {
  sessionId: string;
  cwd: string;
  sync: ConversationSyncState;
  bridgeKey: string;
  launchKey: string;
  scopeKey?: string;
}

/** Raised when attestation fails (signed out or account/workspace changed). */
export class VibeAttestationError extends VibeAcpError {}

export type SettledPrompt = { ok: true; result: AcpPromptResult } | { ok: false; error: unknown };
