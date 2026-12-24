import { setTimeout as delay } from "node:timers/promises";
import type { Message, ToolResultMessage } from "../pi/vibeSeam";
import {
  describeScope,
  isSignedOut,
  readSessionAttestation,
  retainKnownScope,
  scopesConflict,
  signedOutMessage,
  type VibeAttestation,
} from "./account";
import { AcpAbortError, AcpTimeoutError, resolvePromptMaxTimeoutMs } from "./acp-client";
import {
  isMcpParkedCall,
  type ParkedCall,
  settleClientResult,
  toolResultText,
} from "./client-bridge";
import {
  isVibeCompactionError,
  isVibeCompactionUpdate,
  VIBE_COMPACTION_OVERFLOW_MESSAGE,
} from "./compaction";
import { debugLog } from "./debug";
import {
  emitPromptOmissions,
  unqualifiedUsageVersionDisclosure,
  vibeCompactionDisclosure,
  vibeInvocationQuotedDisclosure,
  vibeResumeFallbackDisclosure,
} from "./disclosures";
import { quoteVibeInvocations } from "./invocations";
import { type AcpUsage, readUsageMeta } from "./protocol";
import { clearVibeModelsCache } from "./provider-models";
import { createWarmVibeSession } from "./session-create";
import {
  claimSessionLock,
  configuredVibeHome,
  isLockOwnerAlive,
  releaseSessionLock,
} from "./session-lock";
import {
  canContinueSession,
  describeBridge,
  describeLaunch,
  describeRebuild,
  describeSyncChange,
  describeTranscriptChange,
  effectiveEnv,
  fingerprintMessages,
  fingerprintText,
  matchDeliveries,
  PARKED_EXPIRY_DETAIL,
  renderColdPrompt,
  renderDeltaPrompt,
  renderInstructionsUpdatePrompt,
  sessionKey,
} from "./session-runtime";
import {
  type ConversationSyncState,
  type PersistedVibeSession,
  type PersistedVibeSessionRecord,
  type ResumableSession,
  type SessionDecision,
  type SessionDecisionReason,
  type SessionDropReason,
  VibeAttestationError,
  type VibeProviderTurnOptions,
  type VibeProviderTurnResult,
  type WarmSession,
  type WarmSessionInfo,
} from "./session-types";
import { isVerifiedUsageVersion } from "./usage-version";
import {
  applyConfig,
  assertDirectory,
  decidePermission,
  explainTurnError,
  mergeUsage,
  reconcileTurnUsage,
  stripAnsi,
  VibeAcpError,
  type VibeDoctorResult,
} from "./vibe";

/** How long a turn waits for sibling parks before handing them to Pi together. */
const PARK_COLLECT_MS = 120;
/** Silence longer than this is reported as silence rather than as activity. */
const IDLE_REPORT_MS = 10_000;

const DEFAULT_PROVIDER_TIMEOUT_MS = 900_000;

/**
 * Deadline for an action parked on Pi.
 *
 * It is deliberately not the prompt's inactivity deadline: Vibe is not silent,
 * it is blocked on us, and the wait may include a human approval. When it
 * expires the action fails and the worker is dropped rather than held forever,
 * so a lost Pi continuation cannot pin an agent process indefinitely.
 */
const PARKED_CALL_TIMEOUT_MS = 30 * 60_000;
/**
 * How long a warm worker is kept with nothing to do. It costs 160-280 MB while
 * open, and `/model` can stay on Vibe for hours, so a worker that has not been
 * prompted for this long is closed through the ordinary disposal path.
 */
const DEFAULT_IDLE_REAP_MS = 15 * 60_000;

/** How a turn ended: an answer, or actions handed to Pi. */
type TurnBoundary =
  | { kind: "done"; stopReason: string; cancelled: boolean; usage?: AcpUsage }
  | { kind: "parked"; parks: ParkedCall[] };

/**
 * Manages warm `vibe-acp` sessions keyed by working directory and Pi session so
 * multi-turn Pi conversations reuse Vibe's live session and only send
 * incremental deltas. Two Pi sessions in the same directory get separate warm
 * workers instead of replacing each other's conversation and prompt cache.
 */
export class VibeSessionPool {
  /**
   * Warm sessions, one per Pi session in a workspace, with no cap on how many
   * are retained.
   *
   * The idle reaper only closes a worker that owns no work. A count cap would
   * also need to choose among recently used workers without racing a new turn.
   * Teardown serializes restores within a workspace, not across workers sharing
   * the same Vibe configuration (including workers in other Pi processes).
   */
  private readonly sessions = new Map<string, WarmSession>();
  /** Closed workers that can be resumed through `session/load` on return. */
  private readonly resumable = new Map<string, ResumableSession>();
  /** Per-key turn chain: one ACP session cannot serve two prompts at once. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Agents being opened ahead of a turn, so a request for the same key waits. */
  private readonly prewarming = new Map<
    string,
    { abort: AbortController; task: Promise<void>; cwd: string }
  >();
  /** Why the last turn for each key kept or rebuilt its session. */
  private readonly decisions = new Map<string, { cwd: string; decision: SessionDecision }>();
  /** Teardowns still finishing, keyed by workspace so reset can wait for them. */
  private readonly teardowns = new Map<string, Promise<void>>();
  /**
   * Vibe session ids this process has claimed on disk.
   *
   * A claim is scoped to the process, not to one key: the same conversation must
   * survive being parked as resumable and loaded again. It is dropped as soon as
   * no key holds the id any more, so another Pi process can resume it then.
   */
  private readonly claimed = new Set<string>();
  /**
   * Owners of persisted sessions refused in this process, per key.
   *
   * Only used to explain the next decision: a turn that had to cold-start
   * because another Pi process owns its Vibe session otherwise looks like an
   * unexplained loss of continuity. A remote owner is kept separately because
   * its pid says nothing about whether it is still running here.
   */
  private readonly foreign = new Map<string, { pid: number; remote: boolean }>();
  /** A resume point dropped because the claim could not be taken for an environmental reason. */
  private readonly unclaimed = new Map<string, string>();
  /** How long a resident worker may sit idle before it is closed. 0 disables. */
  private readonly idleReapMs: number;
  /** Durable hook for completed sync points; failures never break a turn. */
  private readonly onPersist?: (
    record: PersistedVibeSessionRecord,
    piSessionId?: string,
  ) => void | Promise<void>;
  /** The account's Vibe home, where cross-process session claims live. */
  private readonly fixedVibeHome?: string;
  private sessionVibeHome: string | undefined;

  constructor(
    options: {
      idleReapMs?: number;
      onPersist?: (
        record: PersistedVibeSessionRecord,
        piSessionId?: string,
      ) => void | Promise<void>;
      vibeHome?: string;
    } = {},
  ) {
    this.idleReapMs = options.idleReapMs ?? DEFAULT_IDLE_REAP_MS;
    this.onPersist = options.onPersist;
    this.fixedVibeHome = options.vibeHome;
  }

  private lockHome(): string | undefined {
    return configuredVibeHome(this.fixedVibeHome ?? this.sessionVibeHome);
  }

  /** The account's fixed Vibe home, when this pool belongs to one. */
  get vibeHome(): string | undefined {
    return configuredVibeHome(this.fixedVibeHome);
  }

  getStatus(cwd: string, sessionId?: string): WarmSessionInfo | undefined {
    const session = this.sessions.get(sessionKey(cwd, sessionId));
    if (!session) return undefined;
    return {
      sessionId: session.sessionId,
      cwd: session.cwd,
      applied: { ...session.applied },
      cumulativeUsage: session.cumulativeUsage ? { ...session.cumulativeUsage } : undefined,
    };
  }

  /** Agent identity and options from the warm session, so `/vibe` need not spawn one. */
  getDoctor(cwd: string, sessionId?: string): VibeDoctorResult | undefined {
    const session = this.sessions.get(sessionKey(cwd, sessionId));
    const doctor = session?.doctor;
    if (!doctor) return undefined;
    return {
      agent: doctor.agent ? { ...doctor.agent } : undefined,
      protocolVersion: doctor.protocolVersion,
      authMethods: [...doctor.authMethods],
      configOptions: doctor.configOptions.map((option) => ({
        ...option,
        ...(option.options ? { options: option.options.map((choice) => ({ ...choice })) } : {}),
      })),
      attestation: session.attestation,
    };
  }

  /** Refresh account/workspace/budget attestation on an idle warm worker without spawning a new process. */
  async refreshAttestation(
    cwd: string,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<VibeAttestation | undefined> {
    const session = this.sessions.get(sessionKey(cwd, sessionId));
    if (!session) return undefined;
    if (session.pending || session.active) return session.attestation;
    const fresh = await readSessionAttestation(session.client, session.sessionId, { signal });
    session.attestation = retainKnownScope(session.attestation, fresh);
    return session.attestation;
  }

  /**
   * Whether a warm worker may outlive a switch to another provider.
   *
   * Each worker runs against its account's own private `VIBE_HOME`, so switching
   * models never touches another account or a shared home. Any idle worker with
   * no work in flight can stay warm until the ordinary idle reap, preserving its
   * conversation and prompt cache if the user switches back.
   */
  canRetainOnModelSwitch(cwd: string, sessionId?: string): boolean {
    const key = sessionKey(cwd, sessionId);
    const session = this.sessions.get(key);
    if (!session || this.prewarming.has(key) || this.ownsWork(key, session)) return false;
    return true;
  }

  /** Adopt a persisted completed session when a Pi session starts or resumes. */
  async adoptPersisted(
    cwd: string,
    sessionId: string | undefined,
    persisted: PersistedVibeSession,
  ): Promise<void> {
    if (persisted.cwd !== cwd) return;
    const key = sessionKey(cwd, sessionId);
    // One Vibe conversation, one writer: a second key adopting the same session
    // would append a different Pi transcript to it. The other key keeps it.
    if (this.holdsVibeSession(persisted.sessionId, key)) return;
    // Vibe cannot rewind. A record that is behind a sync point this process
    // already reached for the same conversation describes a branch whose turns
    // Vibe has already answered, so loading it would hand the model context the
    // Pi branch discarded. The branch starts cold instead.
    const known = this.resumable.get(key);
    if (
      known &&
      known.sessionId === persisted.sessionId &&
      known.sync.syncedInputCount > persisted.sync.syncedInputCount
    ) {
      debugLog("session.rewind-refused", {
        cwd: persisted.cwd,
        sessionId: persisted.sessionId,
        adopted: persisted.sync.syncedInputCount,
        known: known.sync.syncedInputCount,
      });
      this.resumable.delete(key);
      this.foreign.delete(key);
      await this.releaseClaims();
      return;
    }
    await this.rememberResumable(key, {
      sessionId: persisted.sessionId,
      cwd: persisted.cwd,
      sync: { ...persisted.sync },
      bridgeKey: persisted.bridgeKey,
      launchKey: persisted.launchKey,
      ...(persisted.scopeKey ? { scopeKey: persisted.scopeKey } : {}),
    });
  }

  /**
   * Forget any resume point for this key.
   *
   * The caller found the conversation further ahead than the branch it is on, so
   * nothing here may load it. Dropping the snapshot is also what stops a prewarm
   * from restoring it before a turn can object, and releases the claim once
   * nothing else in this process holds the id.
   */
  async forgetResumable(cwd: string, sessionId: string | undefined): Promise<void> {
    const key = sessionKey(cwd, sessionId);
    if (!this.resumable.delete(key)) return;
    this.foreign.delete(key);
    this.unclaimed.delete(key);
    await this.releaseClaims();
  }

  /**
   * Keep a completed conversation resumable, but only while this process owns it.
   *
   * The claim is what stops a second Pi process from loading the same Vibe
   * session and appending its own transcript. A refused claim drops the snapshot
   * instead of keeping a resume point that would corrupt the conversation.
   */
  private async rememberResumable(
    key: string,
    snapshot: ResumableSession | undefined,
  ): Promise<void> {
    if (!snapshot) return;
    const claim = await claimSessionLock(snapshot.sessionId, this.lockHome());
    if (!claim.ok) {
      if (claim.reason === "held") this.foreign.set(key, claim.owner);
      // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
      else this.unclaimed.set(key, "the lock directory could not be written");
      debugLog("session.snapshot-refused", {
        cwd: snapshot.cwd,
        sessionId: snapshot.sessionId,
        reason: claim.reason,
        ownerPid: claim.reason === "held" ? claim.owner.pid : undefined,
      });
      this.resumable.delete(key);
      return;
    }
    this.claimed.add(snapshot.sessionId);
    this.foreign.delete(key);
    this.unclaimed.delete(key);
    this.resumable.set(key, snapshot);
  }

  /**
   * Record this process as the owner of a conversation it is about to keep open.
   *
   * A claim is taken on creation too, not only on resume: another Pi process can
   * read this conversation's persisted entry later, and must find it owned rather
   * than free to load.
   */
  private async ownSession(session: WarmSession): Promise<void> {
    const claim = await claimSessionLock(session.sessionId, this.lockHome());
    if (claim.ok) {
      this.claimed.add(session.sessionId);
      return;
    }
    // Nothing can undo a conversation this process is already running, and the
    // other process is the one that will refuse to load it, so this is a note.
    debugLog("session.claim-unavailable", {
      cwd: session.cwd,
      sessionId: session.sessionId,
      reason: claim.reason,
      ownerPid: claim.reason === "held" ? claim.owner.pid : undefined,
    });
  }

  /**
   * Drop claims for conversations no key here holds any more.
   *
   * Cheap, idempotent, and called wherever sessions or resume points disappear,
   * so a released claim never lingers into the next Pi process.
   */
  private async releaseClaims(): Promise<void> {
    if (this.claimed.size === 0) return;
    const held = new Set<string>();
    for (const session of this.sessions.values()) held.add(session.sessionId);
    for (const snapshot of this.resumable.values()) held.add(snapshot.sessionId);
    for (const id of [...this.claimed]) {
      if (held.has(id)) continue;
      this.claimed.delete(id);
      await releaseSessionLock(id, this.lockHome());
    }
  }

  /** Whether another key in this pool already owns a Vibe session id. */
  private holdsVibeSession(vibeSessionId: string, exceptKey: string): boolean {
    for (const [key, session] of this.sessions) {
      if (key !== exceptKey && session.sessionId === vibeSessionId) return true;
    }
    for (const [key, snapshot] of this.resumable) {
      if (key !== exceptKey && snapshot.sessionId === vibeSessionId) return true;
    }
    return false;
  }

  /** Snapshot a completed session for later `session/load`. */
  private resumableFrom(session: WarmSession): ResumableSession | undefined {
    if (!session.sync) return undefined;
    return {
      sessionId: session.sessionId,
      cwd: session.cwd,
      sync: { ...session.sync },
      bridgeKey: session.bridgeKey,
      launchKey: session.launchKey,
      ...(session.attestation?.scopeKey ? { scopeKey: session.attestation.scopeKey } : {}),
    };
  }

  /** Remember a completed session before a close that should stay resumable. */
  private async snapshotResumable(key: string, session: WarmSession): Promise<void> {
    await this.rememberResumable(key, this.resumableFrom(session));
  }

  /**
   * Handle a switch away from a `vibe/*` model.
   *
   * An idle worker stays warm until the idle reaper. A worker with work in
   * flight or prewarming closes now.
   */
  async suspendOnModelSwitch(cwd: string, sessionId?: string): Promise<void> {
    const key = sessionKey(cwd, sessionId);
    const session = this.sessions.get(key);
    if (!session) return;
    if (this.canRetainOnModelSwitch(cwd, sessionId)) return;
    const snapshot = !this.ownsWork(key, session) ? this.resumableFrom(session) : undefined;
    await this.reset(cwd, sessionId);
    // Claimed after the reset, which releases the id along with the worker's
    // slot; a refused claim leaves the conversation closed and cold.
    await this.rememberResumable(key, snapshot);
  }

  /**
   * Why the last turn for this workspace and Pi session reused or rebuilt its
   * session. Kept per key rather than per live worker: the interesting case is
   * usually a rebuild, which leaves no warm session to ask.
   */
  getLastDecision(cwd: string, sessionId?: string): SessionDecision | undefined {
    const stored = this.decisions.get(sessionKey(cwd, sessionId));
    if (!stored) return undefined;
    return { ...stored.decision };
  }

  async reset(cwd?: string, sessionId?: string): Promise<void> {
    const scoped = cwd !== undefined && sessionId !== undefined;
    const key = cwd === undefined ? undefined : sessionKey(cwd, sessionId);
    const inScope = (candidateKey: string, entryCwd: string): boolean =>
      cwd === undefined || (scoped ? candidateKey === key : entryCwd === cwd);

    const warming = [...this.prewarming.entries()]
      .filter(([candidateKey, entry]) => inScope(candidateKey, entry.cwd))
      .map(([, entry]) => entry);
    const sessions = [...this.sessions.entries()]
      .filter(([candidateKey, session]) => inScope(candidateKey, session.cwd))
      .map(([, session]) => session);
    for (const [candidateKey, session] of [...this.sessions.entries()]) {
      if (inScope(candidateKey, session.cwd)) this.sessions.delete(candidateKey);
    }
    for (const [candidateKey, stored] of [...this.decisions.entries()]) {
      if (inScope(candidateKey, stored.cwd)) this.decisions.delete(candidateKey);
    }
    for (const [candidateKey, resumable] of [...this.resumable.entries()]) {
      if (inScope(candidateKey, resumable.cwd)) this.resumable.delete(candidateKey);
    }

    // Abort the handshake instead of leaving a child alive until its deadline.
    // Keep it tracked until teardown so a later turn cannot race its cleanup.
    for (const entry of warming) entry.abort.abort();
    await Promise.all([
      ...warming.map((entry) => entry.task),
      ...sessions.map((session) => this.teardown(session.cwd, session)),
    ]);
    // Background teardowns are not in `sessions` any more, but they still own the
    // persisted settings this workspace shares.
    await this.awaitTeardowns(cwd);
    // Anything this call removed is now free for another Pi process to resume.
    await this.releaseClaims();
  }

  /** Dispose a worker and track the in-flight teardown for this workspace. */
  private teardown(cwd: string, session: WarmSession): Promise<void> {
    const previous = this.teardowns.get(cwd) ?? Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(() => closeSession(session))
      .catch(() => undefined);
    this.teardowns.set(cwd, task);
    void task.then(() => {
      if (this.teardowns.get(cwd) === task) this.teardowns.delete(cwd);
    });
    return task;
  }

  /** Wait for teardowns still finishing in this workspace (or all workspaces). */
  private async awaitTeardowns(cwd?: string): Promise<void> {
    const pending =
      cwd === undefined
        ? [...this.teardowns.values()]
        : [this.teardowns.get(cwd)].filter((task): task is Promise<void> => task !== undefined);
    await Promise.all(pending.map((task) => task.catch(() => undefined)));
  }

  /**
   * Keep a reaper armed for a worker that is resident in the pool.
   *
   * Without it, a session that is never switched away from stays open for the
   * life of the Pi session, holding 160-280 MB nothing is going to prompt. The
   * check runs on an interval rather than on a single "now I am idle" edge, so a
   * worker that becomes idle in the middle of a turn's life is still caught; a
   * check that finds work in flight re-arms instead of reaping.
   */
  private armIdleReap(key: string, session: WarmSession): void {
    clearIdleReap(session);
    if (this.idleReapMs <= 0) return;
    session.idleReap = setTimeout(() => {
      session.idleReap = undefined;
      // Reset, or replaced by another session for this key.
      if (this.sessions.get(key) !== session) return;
      if (this.ownsWork(key, session)) {
        this.armIdleReap(key, session);
        return;
      }
      debugLog("session.idle-reap", {
        cwd: session.cwd,
        sessionId: session.sessionId,
        idleMs: this.idleReapMs,
      });
      this.recordDecision(key, session.cwd, {
        reason: "idle-expiry",
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        detail: "the previous worker reached its idle limit",
        reused: false,
      });
      void this.snapshotResumable(key, session)
        .catch(() => undefined)
        .then(() => this.dropSession(key, session).catch(() => undefined));
    }, this.idleReapMs);
    session.idleReap.unref?.();
  }

  /**
   * Whether something still owns this worker.
   *
   * A parked turn counts: its prompt is waiting on Pi, and closing the agent
   * would drop the request Pi is about to answer. So does a queued turn or an
   * open handshake.
   */
  private ownsWork(key: string, session: WarmSession): boolean {
    return (
      session.pending !== undefined ||
      session.active !== undefined ||
      this.queues.has(key) ||
      this.prewarming.has(key)
    );
  }

  /**
   * Open the agent for a workspace before the first turn needs it.
   *
   * The handshake — spawn, `initialize`, `session/new`, first config write —
   * costs seconds and produces no output, and without this it lands entirely
   * inside the user's first turn. `session_start` and `model_select` know the
   * model before any prompt exists, which is the whole opportunity.
   *
   * Failures are swallowed: warming is an optimization, never a reason to
   * break a session.
   */
  prewarm(options: VibeProviderTurnOptions): Promise<void> {
    const cwd = options.cwd;
    const key = sessionKey(cwd, options.sessionId);
    const launchKey = describeLaunch(options);
    const existing = this.sessions.get(key);
    if (existing?.launchKey === launchKey) {
      debugLog("prewarm.skipped", { cwd, reason: "session-exists", model: options.model });
      return Promise.resolve();
    }
    // A queued or parked turn still owns this key. In particular, a parked
    // prompt is waiting on Pi even after its turn leaves the queue.
    if (this.queues.has(key) || existing?.pending) {
      debugLog("prewarm.skipped", { cwd, reason: "turn-in-flight", model: options.model });
      return Promise.resolve();
    }
    const inflight = this.prewarming.get(key);
    if (inflight) return inflight.task;

    const abort = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal;
    if (signal.aborted) return Promise.resolve();
    debugLog("prewarm.start", { cwd, model: options.model, thinking: options.thinking });
    const task = this.prewarmNow(options, signal)
      .catch(() => undefined)
      .finally(() => {
        if (this.prewarming.get(key)?.task === task) this.prewarming.delete(key);
      });
    this.prewarming.set(key, { abort, task, cwd });
    return task;
  }

  private async prewarmNow(options: VibeProviderTurnOptions, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    await assertDirectory(options.cwd);
    const key = sessionKey(options.cwd, options.sessionId);
    // A worker closing in the background is still putting the persisted model
    // back; reading it now would snapshot the value it is replacing.
    await this.awaitTeardowns(options.cwd);
    if (signal.aborted) return;
    // Nothing is using it and it was launched differently: it can never serve
    // this key's turns, so replace it instead of warming beside it.
    const stale = this.sessions.get(key);
    if (stale) await this.dropSession(key, stale);
    if (signal.aborted) return;

    const startedAt = Date.now();
    const bridgeKey = describeBridge(options.capabilities, options.bridgeTools);
    const candidate = this.resumable.get(key);
    const matching =
      candidate &&
      candidate.bridgeKey === bridgeKey &&
      candidate.launchKey === describeLaunch(options)
        ? candidate
        : undefined;
    // A non-matching snapshot is left in place: the tool set can still be
    // settling when a prewarm runs, and the turn's own comparison is what can
    // retire it with certainty. Deleting here would lose a valid resume point.
    let session: WarmSession;
    if (matching) {
      try {
        session = await this.createSession({ ...options, signal }, bridgeKey, matching);
        this.resumable.delete(key);
      } catch (error) {
        if (signal.aborted || error instanceof AcpAbortError) throw error;
        debugLog("prewarm.restore-failed", { cwd: options.cwd, sessionId: matching.sessionId });
        this.resumable.delete(key);
        // The snapshot is gone and the replacement has its own id.
        await this.releaseClaims();
        session = await this.createSession({ ...options, signal }, bridgeKey);
      }
    } else {
      session = await this.createSession({ ...options, signal }, bridgeKey);
    }
    debugLog("prewarm.ready", { cwd: options.cwd, ms: Date.now() - startedAt });
    // A reset, or a turn that opened its own agent while this one was starting,
    // means this session is surplus. Dispose it rather than leak a process.
    if (signal.aborted || this.sessions.has(key)) {
      debugLog("prewarm.discarded", {
        cwd: options.cwd,
        cancelled: signal.aborted,
        sessionTaken: this.sessions.has(key),
      });
      await closeSession(session);
      // A reset may have released this id before it was claimed here.
      await this.releaseClaims();
      return;
    }
    await this.ownSession(session);
    this.sessions.set(key, session);
    // A live worker holds this key now, so no resume point for it can ever be
    // consulted again: the turn reuses the worker or rebuilds cold. Dropping a
    // snapshot that did not match this prewarm also frees its claim, which would
    // otherwise block another Pi from resuming a conversation this one will never
    // load.
    if (this.resumable.delete(key)) await this.releaseClaims();
    this.armIdleReap(key, session);
  }

  async runTurn(options: VibeProviderTurnOptions): Promise<VibeProviderTurnResult> {
    const { cwd, signal } = options;
    if (signal?.aborted) throw new AcpAbortError("prompt");
    const key = sessionKey(cwd, options.sessionId);

    let stopListening: (() => void) | undefined;
    const cancelledWhileQueued =
      signal &&
      new Promise<never>((_, reject) => {
        const onAbort = () => reject(new AcpAbortError("prompt"));
        signal.addEventListener("abort", onAbort, { once: true });
        stopListening = () => signal.removeEventListener("abort", onAbort);
      });

    // Only one turn can own the ACP session. Keep the internal chain intact
    // even if a queued caller cancels and stops waiting for its slot.
    const previous = this.queues.get(key) ?? Promise.resolve();
    const turn = previous
      // Adopt an agent that was opened ahead of this turn instead of paying the
      // handshake a second time.
      .then(() => this.prewarming.get(key)?.task)
      .then(() => {
        stopListening?.();
        return this.runTurnNow(options);
      });
    const settled = turn.catch(() => undefined);
    this.queues.set(key, settled);
    void settled.then(() => {
      if (this.queues.get(key) === settled) this.queues.delete(key);
    });
    return cancelledWhileQueued ? Promise.race([turn, cancelledWhileQueued]) : turn;
  }

  private async runTurnNow(options: VibeProviderTurnOptions): Promise<VibeProviderTurnResult> {
    await assertDirectory(options.cwd);
    if (options.signal?.aborted) throw new AcpAbortError("prompt");
    const key = sessionKey(options.cwd, options.sessionId);
    // Same reason as prewarm: a replacement worker must read the settings the
    // previous one has finished restoring, not the ones it is mid-way through.
    await this.awaitTeardowns(options.cwd);
    if (options.signal?.aborted) throw new AcpAbortError("prompt");

    const systemPrompt = options.systemPrompt?.trim() ?? "";
    const systemPromptFingerprint = fingerprintText(systemPrompt);
    const bridgeKey = describeBridge(options.capabilities, options.bridgeTools);
    const launchKey = describeLaunch(options);

    let session: WarmSession | undefined;
    let promptText: string | undefined;
    let reusedSession = false;
    let createdInTurn = false;
    let deliveries: Array<{ call: ParkedCall; result: ToolResultMessage }> = [];
    // Emitted inside the try block below: a strict-mode refusal must drop a
    // freshly created or restored worker through the same cleanup as any other
    // pre-dispatch failure, not leave it warm with no prompt ever sent.
    const promptDisclosureSlices: Array<readonly Message[]> = [];
    // Named once per turn and recorded in `finally`, so every exit path — reuse,
    // rebuild, park, cancel, timeout — explains itself the same way.
    let selection: { reason: SessionDecisionReason; detail: string } | undefined;
    let dropNote: SessionDropReason | undefined;

    // Mid-turn resume: Pi ran the action Vibe is waiting on, so answer the parked
    // request and pick the same Vibe turn back up instead of starting a new one.
    const waiting = this.sessions.get(key);
    if (waiting?.pending) {
      deliveries = matchDeliveries(options.messages, waiting.parks);
      // A resumed turn still runs under the capabilities negotiated at
      // `initialize`. If Pi's toolset changed since the park, the agent could
      // hand back an action this turn can no longer execute, so rebuild instead.
      // The launch profile is not part of this check: answering a request the
      // running agent already made spawns nothing, so how it was launched is
      // irrelevant until the next prompt. The reuse path below does check it.
      if (deliveries.length > 0 && waiting.bridgeKey === bridgeKey) {
        session = waiting;
        reusedSession = true;
        // The same request is still in flight; there is nothing new to prompt.
        promptText = undefined;
        selection = {
          reason: "resumed",
          // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
          detail: "Pi's tool results resumed the turn that was parked on them",
        };
      } else {
        selection =
          deliveries.length > 0
            ? {
                reason: "capabilities-changed",
                // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
                detail: "the parked turn was cancelled because Pi's client tools changed",
              }
            : {
                reason: "abandoned-prompt",
                detail:
                  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
                  "the parked turn was cancelled: Pi moved on without reporting its action's result",
              };
        // Pi's transcript moved on without delivering (abort, retry, or a new
        // user turn). Cancel the suspended turn: leaving it running would wedge
        // the workspace behind a prompt nobody is left to answer.
        await this.abandonPending(key, waiting);
      }
    }

    let restoredSync: ConversationSyncState | undefined;
    if (!session) {
      // A live worker for this key owns the slot. Replacing it would orphan an
      // agent process and its settings claim, so let the reconcile below decide
      // and leave the snapshot for a later turn.
      const live = this.sessions.get(key);
      const candidate = live ? undefined : this.resumable.get(key);
      if (candidate) {
        if (
          candidate.bridgeKey !== bridgeKey ||
          candidate.launchKey !== launchKey ||
          describeSyncChange(candidate.sync, options.messages) !== undefined
        ) {
          this.resumable.delete(key);
        } else {
          try {
            debugLog("session.restore", { cwd: options.cwd, sessionId: candidate.sessionId });
            session = await this.createSession(options, bridgeKey, candidate);
            restoredSync = candidate.sync;
            this.resumable.delete(key);
            reusedSession = true;
            selection = {
              reason: "restored",
              // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
              detail: "the persisted Vibe session was loaded after the previous worker closed",
            };
            await this.ownSession(session);
            this.sessions.set(key, session);
            this.armIdleReap(key, session);
          } catch (error) {
            if (error instanceof AcpAbortError) throw error;
            if (error instanceof VibeAttestationError) {
              this.resumable.delete(key);
              throw error;
            }
            debugLog("session.restore-failed", {
              cwd: options.cwd,
              sessionId: candidate.sessionId,
            });
            this.resumable.delete(key);
            options.onDisclosure?.(vibeResumeFallbackDisclosure());
            session = undefined;
          }
        }
      }
    }

    if (!session) {
      const current = this.sessions.get(key);
      // A different tool set means a different delegation contract, which can
      // only be negotiated at `initialize`; a different launch means a different
      // program, which no amount of negotiation can turn into this one.
      const compatible =
        current !== undefined && current.bridgeKey === bridgeKey && current.launchKey === launchKey;
      // Opened ahead of the first turn and never prompted: there is no
      // conversation to reconcile, so adopt the running agent and send a cold
      // prompt. Disposing it here would throw away the handshake we prewarmed.
      const idle = compatible && current.pending === undefined && current.sync === undefined;
      const canReuse = compatible && canContinueSession(current, options.messages);
      // Reusing with a new system prompt means re-stating it inside the same
      // conversation: the agent is already running, and its earlier prompt text
      // cannot be replaced retroactively.
      const instructionsChanged =
        canReuse && current.sync?.systemPromptFingerprint !== systemPromptFingerprint;

      if (idle && current) {
        debugLog("session.adopt", { cwd: options.cwd, sessionId: current.sessionId });
        session = current;
        promptText = renderColdPrompt(systemPrompt, options.messages);
        promptDisclosureSlices.push(options.messages);
        selection ??= {
          reason: "adopted",
          // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
          detail: "adopted the prewarmed agent before its first prompt",
        };
      } else if (canReuse && current?.sync) {
        debugLog("session.reuse", { cwd: options.cwd, sessionId: current.sessionId });
        session = current;
        reusedSession = true;
        const deltaMessages = options.messages.slice(current.sync.syncedInputCount + 1);
        promptText = instructionsChanged
          ? renderInstructionsUpdatePrompt(systemPrompt, deltaMessages)
          : renderDeltaPrompt(deltaMessages);
        promptDisclosureSlices.push(deltaMessages);
        selection ??= instructionsChanged
          ? {
              reason: "instructions-updated",
              detail:
                // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
                "Pi's system prompt changed, so the new instructions were sent with the delta",
            }
          : {
              reason: "reused",
              // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
              detail: "the transcript continued the warm session, so only the delta was sent",
            };
      } else {
        // Diagnostics only: this names the rebuild the branch above decided on,
        // and never decides anything itself.
        selection ??= describeRebuild({
          current,
          bridgeChanged: current !== undefined && current.bridgeKey !== bridgeKey,
          launchChanged: current !== undefined && current.launchKey !== launchKey,
          divergence: current ? describeTranscriptChange(current, options.messages) : undefined,
          priorDecision: this.decisions.get(key)?.decision,
        });
        if (current) {
          debugLog("session.replaced", {
            cwd: options.cwd,
            sessionId: current.sessionId,
            bridgeChanged: current.bridgeKey !== bridgeKey,
            launchChanged: current.launchKey !== launchKey,
          });
          await this.dropSession(key, current);
        }
        try {
          session = await this.createSession(options, bridgeKey);
          createdInTurn = true;
        } catch (error) {
          if (!options.signal?.aborted) {
            this.recordDecision(key, options.cwd, {
              reason: "open-failed",
              // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
              detail: "could not open a new ACP session",
              reused: false,
            });
          }
          throw error;
        }
        await this.ownSession(session);
        this.sessions.set(key, session);
        this.armIdleReap(key, session);
        promptText = renderColdPrompt(systemPrompt, options.messages);
        promptDisclosureSlices.push(options.messages);
      }
    }

    if (restoredSync) {
      const deltaMessages = options.messages.slice(restoredSync.syncedInputCount + 1);
      promptText =
        restoredSync.systemPromptFingerprint !== systemPromptFingerprint
          ? renderInstructionsUpdatePrompt(systemPrompt, deltaMessages)
          : renderDeltaPrompt(deltaMessages);
      promptDisclosureSlices.push(deltaMessages);
    }

    // Verify signed-in account/workspace before reusing or adopting a warm
    // worker. Mid-turn tool deliveries resume an already-running prompt and
    // newly created sessions were just attested in `createSession`.
    if (deliveries.length === 0 && !createdInTurn && !restoredSync) {
      const fresh = await readSessionAttestation(session.client, session.sessionId, {
        signal: options.signal,
      });
      if (isSignedOut(fresh)) {
        await this.dropSession(key, session);
        clearVibeModelsCache();
        throw new VibeAttestationError(signedOutMessage(fresh));
      }
      if (scopesConflict(session.attestation?.scopeKey, fresh.scopeKey)) {
        const previous = describeScope(session.attestation?.scope);
        const current = describeScope(fresh.scope);
        await this.dropSession(key, session);
        clearVibeModelsCache();
        await this.clearPersisted(options.sessionId);
        throw new VibeAttestationError(
          `Mistral Vibe account changed (${previous} -> ${current}). The warm session was reset; retry to start a fresh session under the new account, or run /vibe status refresh.`,
        );
      }
      session.attestation = retainKnownScope(session.attestation, fresh);
    }

    const previousUsage = session.cumulativeUsage;
    let latestUsage = previousUsage;
    let usageDelta: AcpUsage | undefined;
    let contextTokens: number | undefined;
    let text = "";
    let thinking = "";
    /**
     * A `session/prompt` was written for this turn, or an earlier one is still
     * in flight for this session.
     *
     * Delivery is unknown rather than acknowledged: a prompt that reached the
     * agent can make it write files or run commands before it reports anything,
     * so no update does not mean no effect, and a failure past this point must
     * not be replayed.
     */
    let dispatched = false;
    let compactionIntercepted = false;
    const toolTitles = new Map<string, string>();
    // Client-tool requests are separate from Vibe's own tool-permission flow.
    // Keep the configured policy for Vibe-native actions even when this session
    // advertises Pi tools: an agent may ignore those capabilities and execute its
    // own tools instead (as vibe-acp 3.1.5 does).

    session.active = {
      onUpdate: (update) => {
        if (isVibeCompactionUpdate(update)) {
          compactionIntercepted = true;
          session.pending?.abort.abort();
          return;
        }
        const kind = update.sessionUpdate;
        if (kind === "usage_update") {
          // Occupancy is a gauge, not a counter: it can shrink after compaction.
          // Vibe reports zero when it has no measurement.
          if (
            typeof update.used === "number" &&
            Number.isSafeInteger(update.used) &&
            update.used > 0
          ) {
            contextTokens = update.used;
          }
          const meta = readUsageMeta(update);
          if (meta) {
            latestUsage = mergeUsage(latestUsage, {
              inputTokens: meta.promptTokens,
              outputTokens: meta.completionTokens,
              totalTokens: meta.totalTokens,
              cachedReadTokens: meta.cachedTokens,
            });
          }
          return;
        }
        session.lastUpdateAt = Date.now();
        session.lastStage = kind;
        if (kind === "agent_message_chunk") {
          const chunk = stripAnsi(update.content?.text ?? "");
          if (!chunk) return;
          text += chunk;
          options.onTextDelta?.(chunk);
          return;
        }
        if (kind === "agent_thought_chunk") {
          const chunk = stripAnsi(update.content?.text ?? "");
          if (!chunk) return;
          thinking += chunk;
          options.onThinkingDelta?.(chunk);
          return;
        }
        if (kind === "tool_call" || kind === "tool_call_update") {
          const title = stripAnsi(update.title ?? "").trim();
          if (title && update.toolCallId) toolTitles.set(update.toolCallId, title);
          if (title) options.onToolActivity?.(title);
          return;
        }
      },
      onPermission: async (request) => {
        if (
          !request?.sessionId ||
          request.sessionId !== session.sessionId ||
          options.signal?.aborted
        ) {
          return { outcome: "cancelled" };
        }
        const confirm = options.permission === "approve" ? undefined : options.confirm;
        // A dialog waits on a person, not on the agent. Judging that wait by the
        // prompt's activity clock would time out a turn whose approval is still
        // on screen; the prompt's hard ceiling still bounds it.
        const resume = confirm
          ? session.client.pausePromptInactivity(session.sessionId)
          : undefined;
        try {
          return await decidePermission(
            request,
            options.permission,
            confirm,
            (id) => toolTitles.get(id),
            options.signal,
          );
        } finally {
          resume?.();
        }
      },
    };

    // How long this turn's parked waits may last; a park can arrive from the
    // moment the prompt is sent, so record it before anything is awaited.
    session.parkedCallMs = options.parkedCallMs;

    // Replay any updates that arrived while the turn was parked between Pi turns
    // (for example, after a long-call MCP escalation).
    if (session.bufferedUpdates.length > 0) {
      for (const update of session.bufferedUpdates.splice(0)) {
        session.active.onUpdate(update);
      }
    }

    try {
      for (const slice of promptDisclosureSlices) {
        emitPromptOmissions(slice, options.onDisclosure);
      }
      if (promptText !== undefined) {
        // Vibe acts on a leading /command or /loop, a leading $skill, and any
        // /skill mention outside code. Wrap those tokens in backticks so the
        // prompt reaches the model literally.
        const quoted = quoteVibeInvocations(promptText, session.commandNames);
        const remaining = quoted.remaining[0];
        if (remaining) {
          throw new VibeAcpError(
            `Vibe prompt still contains an unquoted command token: /${remaining.name}`,
          );
        }
        promptText = quoted.text;
        if (quoted.quoted.total > 0) {
          options.onDisclosure?.(vibeInvocationQuotedDisclosure(quoted.quoted));
        }
      }
      if (promptText !== undefined) {
        const wanted: { mode?: string; model?: string; thinking?: string } = {};
        if (options.mode && options.mode !== session.applied.mode) wanted.mode = options.mode;
        if (options.model && options.model !== session.applied.model) wanted.model = options.model;
        if (options.thinking && options.thinking !== session.applied.thinking) {
          wanted.thinking = options.thinking;
        }

        if (wanted.mode || wanted.model || wanted.thinking) {
          const { applied, configOptions } = await applyConfig(
            session.client,
            {
              sessionId: session.sessionId,
              configOptions: session.configOptions,
              modes: session.modes.length ? { availableModes: session.modes } : undefined,
            },
            wanted,
            { signal: options.signal },
          );
          session.applied = { ...session.applied, ...applied };
          session.configOptions = configOptions;
          session.doctor.configOptions = configOptions;
        }
      }

      // Answer Vibe's parked requests from what Pi actually did before resuming,
      // so it continues past them instead of repeating the action.
      for (const { call, result } of deliveries) {
        session.parks.delete(call.id);
        if (isMcpParkedCall(call)) {
          session.bridge?.completePark(call.bridgeCallId, {
            text: toolResultText(result),
            isError: Boolean(result.isError),
          });
        } else {
          settleClientResult({ call, result, terminals: session.terminals });
        }
      }
      // Every action Pi owed has been answered, so the agent is working again and
      // its own inactivity deadline — not the parked deadline — applies.
      if (session.parks.size === 0 && session.parkQueue.length === 0) {
        this.releaseParkedCalls(session);
      }

      // Usage-format semantics are verified per agent version; flag anything
      // else before the prompt is sent so strict mode can refuse without spend.
      if (!isVerifiedUsageVersion(session.doctor.agent?.version)) {
        options.onDisclosure?.(unqualifiedUsageVersionDisclosure(session.doctor.agent?.version));
      }

      if (promptText !== undefined) {
        this.startPrompt(session, promptText, options);
      }
      // Whatever path got here, a prompt is now pending: on a resume it was
      // dispatched by the turn before this one.
      dispatched = session.pending !== undefined;
      // Silence is measured from the moment this turn starts waiting. Without
      // this reset, the first check of any turn that follows a pause reports the
      // pause as agent silence — `vibe · silent 3m` half a second into a turn the
      // agent has not even started thinking about.
      session.lastUpdateAt = Date.now();
      session.lastStage = undefined;
      const boundary = await this.withIdleReport(session, options, () =>
        this.awaitBoundary(session, options),
      );
      if (compactionIntercepted) {
        throw new VibeAcpError(VIBE_COMPACTION_OVERFLOW_MESSAGE);
      }
      if (boundary.kind === "done") {
        // The request is finished, so the next turn is a new prompt rather than
        // a resume of this one.
        session.pending = undefined;
      }

      const boundaryUsage = boundary.kind === "done" ? boundary.usage : undefined;
      // A prompt result covers this turn while the counters seen during it are
      // session-cumulative; treating one as the other reports zero tokens spent.
      const reconciled = reconcileTurnUsage(previousUsage, latestUsage, boundaryUsage);
      latestUsage = reconciled.cumulative;
      usageDelta = reconciled.perTurn;
      session.cumulativeUsage = latestUsage;

      if (boundary.kind === "parked") {
        // This Pi turn ends here. The next one delivers the results and resumes
        // the same Vibe turn, so nothing is marked synced yet.
        return {
          sessionId: session.sessionId,
          stopReason: "tool_use",
          cancelled: false,
          reusedSession,
          text,
          thinking,
          parks: boundary.parks,
          usageDelta,
          contextTokens,
          cumulativeUsage: latestUsage,
          applied: { ...session.applied },
          commitSync: () => undefined,
        };
      }

      const cancelled = boundary.cancelled;
      if (cancelled) {
        // An aborted turn leaves Vibe's internal conversation state uncertain;
        // drop the warm session so the next turn starts cleanly.
        await this.dropSession(key, session);
        dropNote = "cancelled";
      }

      const inputCount = options.messages.length;
      const inputFingerprint = fingerprintMessages(options.messages);

      return {
        sessionId: session.sessionId,
        stopReason: boundary.stopReason,
        cancelled,
        reusedSession,
        text,
        thinking,
        usageDelta,
        contextTokens,
        cumulativeUsage: latestUsage,
        applied: { ...session.applied },
        commitSync: async (assistantMessage) => {
          if (cancelled || this.sessions.get(key) !== session) return;
          session.sync = {
            systemPromptFingerprint,
            syncedInputCount: inputCount,
            syncedInputFingerprint: inputFingerprint,
            syncedAssistantFingerprint: fingerprintMessages([assistantMessage]),
          };
          if (this.onPersist) {
            try {
              await this.onPersist(
                {
                  version: 1,
                  sessionId: session.sessionId,
                  cwd: session.cwd,
                  sync: { ...session.sync },
                  bridgeKey: session.bridgeKey,
                  launchKey: session.launchKey,
                  ...(session.attestation?.scopeKey
                    ? { scopeKey: session.attestation.scopeKey }
                    : {}),
                },
                options.sessionId,
              );
            } catch {
              // Persistence is an optimization; a session file must never break a turn.
            }
          }
        },
      };
    } catch (error) {
      if (session.parkedExpiry) await this.awaitTeardowns(options.cwd);
      else await this.dropSession(key, session);
      if (compactionIntercepted || isVibeCompactionError(error)) {
        dropNote = "error";
        options.onDisclosure?.(vibeCompactionDisclosure());
        throw new VibeAcpError(VIBE_COMPACTION_OVERFLOW_MESSAGE);
      }
      // A turn that failed or timed out took its session with it; naming which
      // one is what explains the rebuild the next turn has to pay for. The error
      // text itself is not kept: `/vibe` reports fixed reasons only.
      dropNote =
        error instanceof AcpTimeoutError
          ? "timeout"
          : error instanceof AcpAbortError
            ? "cancelled"
            : "error";
      throw explainTurnError(error, session.authMethodCount, {
        stage: session.lastStage,
        silentMs: Date.now() - session.lastUpdateAt,
        dispatched,
      });
    } finally {
      session.active = undefined;
      // A resident worker always has a reaper; a session that is still parked
      // keeps one that finds work in flight and re-arms itself, and a session
      // dropped by the catch no longer belongs to the pool.
      if (this.sessions.get(key) === session) this.armIdleReap(key, session);
      // A parked expiry already recorded the close, including when it raced
      // this turn's batch collection.
      if (!session.parkedExpiry) {
        // Every selection path names its reason; the fallback only covers a path
        // that returned without selecting a session, which none does.
        const decided = selection ?? {
          reason: "cold-start" as const,
          // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
          detail: "no warm session for this workspace",
        };
        // A refused persisted session is the one cold start the user cannot infer
        // from anything else, so name the process that owns it.
        const foreign = this.foreign.get(key);
        if (foreign !== undefined) this.foreign.delete(key);
        const unclaimed = this.unclaimed.get(key);
        if (unclaimed !== undefined) this.unclaimed.delete(key);
        const lockOwnerAlive =
          foreign !== undefined && decided.reason === "cold-start"
            ? await isLockOwnerAlive(foreign.pid)
            : false;
        // The refusal may be turns old, so a local owner is named only while it is
        // still running: the note is the one thing here a user acts on. A remote
        // owner cannot be checked at all, and its pid means nothing on this
        // machine, so it is named without one.
        const detail =
          foreign !== undefined && decided.reason === "cold-start" && foreign.remote
            ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
              "the persisted Vibe session is owned by a Pi process on another machine"
            : foreign !== undefined && decided.reason === "cold-start" && lockOwnerAlive
              ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
                `the persisted Vibe session is owned by another live Pi process (pid ${foreign.pid})`
              : unclaimed !== undefined && decided.reason === "cold-start"
                ? // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
                  `the persisted Vibe session was not resumed: ${unclaimed}`
                : decided.detail;
        this.recordDecision(key, options.cwd, {
          reason: decided.reason,
          detail,
          reused: reusedSession,
          sessionId: session.sessionId,
          dropped: dropNote,
        });
      }
      await this.releaseClaims();
    }
  }

  /** Keep one line per turn on how the warm session was kept or rebuilt. */
  private recordDecision(key: string, cwd: string, decision: Omit<SessionDecision, "at">): void {
    const full: SessionDecision = { ...decision, at: Date.now() };
    this.decisions.set(key, { cwd, decision: full });
    debugLog("session.decision", {
      cwd,
      reason: full.reason,
      reused: full.reused,
      sessionId: full.sessionId,
      dropped: full.dropped,
    });
  }

  /**
   * Send the prompt for the turn in flight and remember it.
   *
   * The request is stored rather than awaited: a park ends the Pi turn while
   * Vibe is still working, and the answer is only written on a later turn. The
   * promise is flattened to a value so a rejection nobody is listening to yet
   * cannot surface as an unhandled rejection.
   */
  private startPrompt(
    session: WarmSession,
    promptText: string,
    options: VibeProviderTurnOptions,
  ): void {
    const abort = new AbortController();
    // The inactivity deadline applies to every prompt: an agent that goes quiet
    // is stuck whether or not it can delegate. The wall-clock ceiling is
    // resolved per prompt from the turn's environment (default 8h, configurable
    // with PI_VIBE_ACP_MAX_PROMPT_MS), so a long active task is not cut off while
    // an agent that only emits keepalives still is.
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    const maxTimeoutMs = resolvePromptMaxTimeoutMs(timeoutMs, effectiveEnv(options));
    session.pending = {
      abort,
      settled: session.client
        .prompt(session.sessionId, promptText, { signal: abort.signal, timeoutMs, maxTimeoutMs })
        .then(
          (result) => ({ ok: true as const, result }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
    };
  }

  /**
   * Run `wait` while reporting silence.
   *
   * The turn deadline is fifteen minutes, so an agent that stops talking leaves
   * the user staring at nothing for a quarter of an hour. Reporting the silence
   * is what lets someone tell "still thinking" from "never coming back".
   */
  private async withIdleReport<T>(
    session: WarmSession,
    options: VibeProviderTurnOptions,
    wait: () => Promise<T>,
  ): Promise<T> {
    const reportEvery = options.idleReportMs ?? IDLE_REPORT_MS;
    if (!options.onIdle || reportEvery <= 0) return wait();
    let reportedAt = 0;
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    const arm = (delayMs: number) => {
      timer = setTimeout(check, Math.max(1, delayMs));
      timer.unref?.();
    };
    const check = () => {
      if (stopped) return;
      const now = Date.now();
      const silent = now - session.lastUpdateAt;
      if (silent >= reportEvery && now - reportedAt >= reportEvery) {
        reportedAt = now;
        debugLog("idle.report", { silentMs: silent });
        options.onIdle?.(silent);
        arm(reportEvery);
        return;
      }
      const untilSilent = reportEvery - silent;
      const untilReport = reportEvery - (now - reportedAt);
      arm(Math.min(untilSilent, untilReport));
    };
    arm(reportEvery);
    try {
      return await wait();
    } finally {
      stopped = true;
      if (timer) clearTimeout(timer);
    }
  }

  /** Wait for this turn to either finish or hand an action to Pi. */
  private async awaitBoundary(
    session: WarmSession,
    options: VibeProviderTurnOptions,
  ): Promise<TurnBoundary> {
    const pending = session.pending;
    if (!pending) throw new Error("no prompt is in flight");

    // Requests that arrived while Pi was busy with the previous actions.
    if (session.parkQueue.length > 0) {
      return { kind: "parked", parks: this.drainParks(session) };
    }

    let waiter: (() => void) | undefined;
    // Forward this turn's abort to Vibe while it is the turn we are waiting on.
    // It is detached afterwards: ending at a park abandons this signal, and the
    // agent's work must not be cancelled by it.
    const onAbort = () => pending.abort.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const raced = await Promise.race([
        pending.settled.then((settled) => ({ kind: "settled" as const, settled })),
        new Promise<{ kind: "parked" }>((resolve) => {
          waiter = () => resolve({ kind: "parked" });
          session.parkWaiters.push(waiter);
        }),
      ]);

      if (raced.kind === "parked") {
        // Sibling calls from one model step arrive back to back; collect them
        // into a single set of Pi tool calls instead of several rounds. Keep
        // this wait alive even if the parked deadline closes the worker.
        await delay(PARK_COLLECT_MS);
        if (session.parkedExpiry) throw session.parkedExpiry;
        return { kind: "parked", parks: this.drainParks(session) };
      }

      if (session.parkedExpiry) throw session.parkedExpiry;
      const { settled } = raced;
      if (!settled.ok) {
        if (settled.error instanceof AcpAbortError) {
          return { kind: "done", stopReason: "cancelled", cancelled: true };
        }
        throw settled.error;
      }
      const stopReason = settled.result.stopReason ?? "end_turn";
      return {
        kind: "done",
        stopReason,
        cancelled: stopReason === "cancelled",
        usage: settled.result.usage ?? undefined,
      };
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      if (waiter) {
        const index = session.parkWaiters.indexOf(waiter);
        if (index !== -1) session.parkWaiters.splice(index, 1);
      }
    }
  }

  /** Move queued client-tool requests into the set Pi is about to run. */
  private drainParks(session: WarmSession): ParkedCall[] {
    const parks = session.parkQueue.splice(0, session.parkQueue.length);
    for (const park of parks) session.parks.set(park.id, park);
    return parks;
  }

  /**
   * Start the parked-session deadline and stop judging the wait as agent silence.
   *
   * Vibe asked Pi to act and is blocked on the answer, which may sit behind a
   * human approval or a slow command. The prompt's inactivity clock reads that as
   * a hung agent and kills a turn that is behaving exactly as designed, so it is
   * paused here and replaced by this deadline — which is the wait that lights
   * this clock, not the agent's work. The prompt's hard ceiling stays armed.
   */
  private holdForParkedCalls(session: WarmSession): void {
    if (session.parkedTimer) return;
    const limit = session.parkedCallMs ?? PARKED_CALL_TIMEOUT_MS;
    session.resumePromptInactivity ??= session.client.pausePromptInactivity(session.sessionId);
    if (limit <= 0) return;
    session.parkedTimer = setTimeout(() => {
      session.parkedTimer = undefined;
      void this.expireParkedCalls(session, limit);
    }, limit);
    session.parkedTimer.unref?.();
    debugLog("park.hold", { sessionId: session.sessionId, ms: limit });
  }

  /** Resume the prompt's own clock once Pi has answered every parked call. */
  private releaseParkedCalls(session: WarmSession): void {
    if (session.parkedTimer) {
      clearTimeout(session.parkedTimer);
      session.parkedTimer = undefined;
    }
    const resume = session.resumePromptInactivity;
    session.resumePromptInactivity = undefined;
    if (!resume) return;
    debugLog("park.release", { sessionId: session.sessionId });
    resume();
  }

  /**
   * The parked deadline expired: Pi never reported on the actions it owns.
   *
   * Failing the requests answers the waiting agent instead of leaving it blocked,
   * and the worker is dropped because the suspended turn can no longer be
   * resumed: its results are gone, so every later turn rebuilds from the
   * transcript anyway. Holding the agent would only pin a process nobody can use.
   */
  private async expireParkedCalls(session: WarmSession, limitMs: number): Promise<void> {
    if (this.sessions.get(session.key) !== session) return;
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    const message = `Pi did not report a result for this action within ${formatLimit(limitMs)}`;
    session.parkedExpiry = new Error(message);
    const orphaned = takeParks(session);
    for (const park of orphaned) failParkedCall(session, park, message);
    debugLog("park.expired", {
      cwd: session.cwd,
      sessionId: session.sessionId,
      parks: orphaned.length,
      ms: limitMs,
    });
    this.recordDecision(session.key, session.cwd, {
      reason: "parked-expiry",
      detail: PARKED_EXPIRY_DETAIL,
      reused: false,
    });
    await this.dropSession(session.key, session);
  }

  /**
   * Cancel a turn whose tool results never arrived, then drop the session.
   *
   * The rebuild below would dispose this session anyway: a parked turn never
   * commits its sync state, so it can never be reused. Cancelling first is what
   * guarantees the abandoned agent stops working before its replacement starts,
   * and that the requests it is waiting on are answered rather than dropped with
   * the process.
   */
  private async abandonPending(key: string, session: WarmSession): Promise<void> {
    const pending = session.pending;
    session.pending = undefined;
    session.bufferedUpdates.length = 0;
    pending?.abort.abort();
    for (const park of takeParks(session)) {
      // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
      failParkedCall(session, park, "Pi did not report a result for this action");
    }
    await this.dropSession(key, session);
  }
  private async createSession(
    options: VibeProviderTurnOptions,
    bridgeKey: string,
    resume?: ResumableSession,
  ): Promise<WarmSession> {
    return createWarmVibeSession(
      {
        fixedVibeHome: this.fixedVibeHome,
        setSessionVibeHome: (path) => {
          this.sessionVibeHome = path;
        },
        holdForParkedCalls: (session) => this.holdForParkedCalls(session),
        clearPersisted: (piSessionId) => this.clearPersisted(piSessionId),
      },
      options,
      bridgeKey,
      resume,
    );
  }

  /**
   * Mark the durable Vibe session cleared so a resume refused for an account
   * change is not adopted again on the next turn (which would repeat the refusal).
   */
  private async clearPersisted(piSessionId?: string): Promise<void> {
    if (!this.onPersist) return;
    try {
      await this.onPersist({ version: 1, cleared: true }, piSessionId);
    } catch {
      // Persistence is an optimization; a session file must never break a turn.
    }
  }

  private async dropSession(key: string, session: WarmSession): Promise<void> {
    if (this.sessions.get(key) === session) {
      this.sessions.delete(key);
    }
    await this.teardown(session.cwd, session);
    // A closed worker that was not snapshotted leaves no holder of its id.
    await this.releaseClaims();
  }
}

async function closeSession(session: WarmSession): Promise<void> {
  // Teardown owns every clock: a reaper that fires here would race the disposal
  // it was meant to trigger, and the parked deadline has nothing left to fail.
  clearIdleReap(session);
  clearParkedDeadline(session);
  // Stop a turn still in flight first: closing under it would leave the agent
  // reporting a cancel it never acknowledged.
  session.pending?.abort.abort();
  session.pending = undefined;
  session.bufferedUpdates.length = 0;
  session.terminals.clear();
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  session.bridge?.failAll("Pi session closed while action was parked");
  if (session.closeSupported) {
    await session.client.closeSession(session.sessionId).catch(() => undefined);
  }
  await session.client.dispose().catch(() => undefined);
  await session.bridge?.close().catch(() => undefined);
  session.stagedHome.dispose();
}

function clearIdleReap(session: WarmSession): void {
  if (!session.idleReap) return;
  clearTimeout(session.idleReap);
  session.idleReap = undefined;
}

function clearParkedDeadline(session: WarmSession): void {
  if (session.parkedTimer) {
    clearTimeout(session.parkedTimer);
    session.parkedTimer = undefined;
  }
  session.resumePromptInactivity = undefined;
}

/** Answer or fail one parked action so its waiting caller is never stranded. */
function failParkedCall(session: WarmSession, park: ParkedCall, message: string): void {
  if (isMcpParkedCall(park)) {
    session.bridge?.completePark(park.bridgeCallId, { text: message, isError: true });
  } else {
    park.deferred.fail(message);
  }
}

/** Remove every action still waiting on Pi, so the caller can answer them. */
function takeParks(session: WarmSession): ParkedCall[] {
  const parks = [...session.parks.values(), ...session.parkQueue];
  session.parks.clear();
  session.parkQueue.length = 0;
  return parks;
}

/** `120ms`, `45s`, `30m` — for a deadline the user has to reason about. */
function formatLimit(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1_000)}s`;
  return `${Math.round(ms / 60_000)}m`;
}

export {
  describeBridge,
  describeLaunch,
  describeSessionDecision,
  fingerprintMessages,
  isClientMethodAdvertised,
  matchDeliveries,
  renderColdPrompt,
  renderDeltaPrompt,
  renderInstructionsUpdatePrompt,
} from "./session-runtime";
export {
  type ConversationSyncState,
  type PersistedVibeSession,
  type PersistedVibeSessionRecord,
  parsePersistedVibeSession,
  type SessionDecision,
  type SessionDecisionReason,
  type SessionDropReason,
  type VibeProviderTurnOptions,
  type VibeProviderTurnResult,
  type WarmSessionInfo,
} from "./session-types";
