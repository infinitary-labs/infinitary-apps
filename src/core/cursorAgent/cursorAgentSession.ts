import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ShellAuditBody } from "@shared/auditEvents";
import type { CutOff } from "@shared/authFailure";
import { CURSOR_AGENT_PROVIDER_ID, cursorAgentMissingText } from "@shared/cursorAgent";
import { HERE } from "@shared/deviceNames";
import type { FmUsage } from "@shared/events";
import * as m from "@shared/i18n/messages.generated";
import type { Reasoning } from "@shared/reasoning";
import {
  ACP_AUTH_REQUIRED,
  AcpConnection,
  AcpError,
  type AcpSeen,
  AcpTimeout,
  isRecord,
} from "../acp/acpConnection";
import { crewInstructionsText, promptBlocks } from "../acp/acpPrompt";
import {
  contentText,
  modelChoiceOf,
  type OfferedModel,
  toolArgsOf,
  toolNameOf,
  toolResultText,
  versionAtLeast,
  versionOf,
} from "../acp/acpReading";
import { AcpRecord } from "../acp/acpRecord";
import { type AcpServedTool, AcpToolServer } from "../acp/acpToolServer";
import { CrewGate, pickOption } from "../antigravity/crewHooks";
import { hostEnv, withTaskShell } from "../hostEnv";
import type { ServedInstructions, ServedState } from "../orchestrator/seat";
import { hostPlatform } from "../platform";
import { stageRunbookSkills } from "../runbooks/runbooks";
import type {
  ControlProfile,
  ModelSession,
  SessionEvent,
  SessionImage,
  SessionResume,
  SessionSpec,
} from "../session/session";
import { ShellCalls } from "../session/shellCalls";
import { claimStagingFolder, type StagingFolder } from "../session/stagingFolders";
import type { BoundTool } from "../session/tools";
import { defaultGrokProgram, type GrokProgram } from "./cursorAgentAuth";
import {
  checkIsolation,
  cursorAgentEnv,
  ensureCursorAgentHome,
  ensureCursorAgentShell,
  entryLabel,
  hasCursorAgentTokenFile,
  type IsolationCheck,
} from "./cursorAgentFolder";
import { GROK_GATE } from "./cursorAgentGate";
import { isServedCursorAgentModel } from "./cursorAgentModels";
import { GROK_ACP_WORDS } from "./grokExecutable";

/**
 * One crewmate's conversation on a Cursor plan, run by Grok Build, Cursor's
 * agent program the person installed, in its mode for other apps
 * (`grok agent --no-leader stdio`, the Agent Client Protocol over its stdin
 * and stdout), on the Cursor sign-in the program keeps in the account's own
 * folder (outside request #379; docs/cursor-agent-client.md). Infinitary
 * never reads that sign-in and never calls Cursor itself.
 *
 * The program runs in the account's folder as its home
 * (`cursorAgentFolder.ts`), so it loads none of the person's own rules,
 * skills, hooks, plugins or MCP servers; before each start the session asks
 * the program what it would load and refuses to start when anything comes
 * from outside the working copy. The program runs its own coding tools; the
 * app's tools reach it as a loopback MCP server with a key of its own
 * (`AcpToolServer`), which it names `infinitary__<tool>` and may keep behind
 * its own tool search. Each permission it asks is answered for that one call
 * only. Instructions have no field of their own in the protocol, so the
 * app's arrive at the head of the conversation's first prompt, and again at
 * the head of the next prompt after they change.
 *
 * What it can honestly deliver (`CURSOR_AGENT_CREW_PROFILE`): a steer waits
 * for the next turn; a turn is stopped with `session/cancel`; background
 * work runs inside the program, out of the host's sight; and every failure
 * is prose but a lost sign-in.
 */

export const CURSOR_AGENT_CREW_PROFILE: ControlProfile = {
  steer: "followup-queue",
  interruptGranularity: "turn",
  quotaEvents: false,
  backgroundWork: "client",
  failureSignals: "text",
};

/**
 * The oldest program served: 2.0.13 is the version the program check ran
 * its handshake, tool server, permissions, cancel and resume on.
 */
export const GROK_OLDEST_SERVED = [2, 0, 13] as const;

/**
 * How long each exchange that opens a conversation may wait for the
 * program's answer before the program is stopped. A turn's prompt has no
 * such limit.
 */
const OPEN_WAIT_MS = 120_000;

/** How long a cancelled turn may take to end before its program is stopped. */
const CANCEL_GRACE_MS = 10_000;

/** The Agent Client Protocol version the client speaks. */
const ACP_PROTOCOL_VERSION = 1;

/** What a failed or refused session says, read when said so it speaks the current language. */
export const CURSOR_AGENT_WORDS = {
  get missing() {
    return cursorAgentMissingText();
  },
  get old() {
    return m.accountsCursorAgentTooOld({
      here: HERE.this,
      version: GROK_OLDEST_SERVED.join("."),
    });
  },
  get noTools() {
    return m.accountsCursorAgentNoTools({ here: HERE.this });
  },
  get unchecked() {
    return m.accountsCursorAgentUnchecked({ here: HERE.this });
  },
  notIsolated(found: readonly string[]) {
    return m.accountsCursorAgentNotIsolated({ here: HERE.this, found: found.join(", ") });
  },
  get signedOut() {
    return m.accountsCursorAgentSignedOut({ here: HERE.this });
  },
  get ended() {
    return m.accountsCursorAgentEnded();
  },
  get busy() {
    return m.accountsCursorAgentBusy();
  },
  get noOneShot() {
    return m.accountsCursorAgentNoOneShot();
  },
  get noReader() {
    return m.accountsCursorAgentNoReader();
  },
  get repositorySkillsOff() {
    return m.accountsCursorAgentRepositorySkillsOff({ here: HERE.this });
  },
  get notReopened() {
    return m.accountsCursorAgentNotReopened();
  },
  notOffered(model: string) {
    return m.accountsCursorAgentModelNotOffered({ model });
  },
  unconfirmed(model: string) {
    return m.accountsCursorAgentModelUnconfirmed({ model });
  },
  turnLimit(reason: string | undefined) {
    return m.accountsCursorAgentTurnLimit({
      reason: reason ?? m.accountsCursorAgentTurnLimitUnknown(),
    });
  },
};

export type CursorAgentSessionDeps = {
  /** This app's version, which the client names itself with. */
  clientVersion: string;
  /** Where the program is; the installed `grok` by default. A stand-in replaces it in tests. */
  program?: GrokProgram;
  /** The home folder the program runs in for an account (its binding), or undefined when none. */
  accountHome: (accountId: string) => string | undefined;
  log?: (line: string) => void;
  cancelGraceMs?: number;
  /** How long an exchange that opens a conversation may wait (`OPEN_WAIT_MS`). */
  openWaitMs?: number;
  /** How long the program may take to say what it would load (`ISOLATION_CHECK_MS`). */
  isolationWaitMs?: number;
  now?: () => number;
  /** The home the person's own instructions and skills are read from; this user's by default. */
  home?: string;
  /** The models the program offered when a conversation opened, for the account's own list. */
  onOffered?: (accountId: string, models: readonly OfferedModel[]) => void;
  /**
   * A typed cut-off, a signed-out program, that no failed turn carries:
   * opening the conversation met it before any turn, or a turn already
   * stopped or ended when it came. It is recorded here and the account is
   * withheld as a failed turn's cut-off would withhold it.
   */
  onCutOff?: (accountId: string, cutOff: CutOff) => void;
  /** Platform override for tests; defaults to `hostPlatform()`. */
  platform?: NodeJS.Platform;
  /**
   * What the program said it would load before each start, and each
   * protocol message it was sent or sent back with the process it went to,
   * for a check that keeps a trace of them. A header given for a tool
   * server, which carries its key, is named only as present.
   */
  observe?: (seen: CursorAgentSeen) => void;
  /**
   * The owner's end of every opening this factory has under way: each
   * session still opening then ends as its own `dispose` ends it, its
   * program with it, and the opening fails.
   */
  stopOpening?: AbortSignal;
  /**
   * Whether the program may run the tool call it asks permission for, by the
   * call as it names it (`toolCall`), for a check that bounds what its turns
   * may run: a call refused is answered with the program's reject-once
   * option before the action gate is asked; when unset, the gate alone
   * answers each call.
   */
  permits?: (toolCall: Readonly<Record<string, unknown>>) => boolean;
};

/** What a session's observer sees (`observe`). */
export type CursorAgentSeen = ({ pid: number } & AcpSeen) | { inspected: IsolationCheck };

/** A refusal that carries the class it was typed with. */
class CursorAgentRefusal extends Error {
  constructor(
    message: string,
    readonly cutOff?: CutOff,
  ) {
    super(message);
    this.name = "CursorAgentRefusal";
  }
}

type Live = { acp: AcpConnection; sessionId: string };

type Running = {
  kind: "running";
  resolve: () => void;
  /** The turn's own words and pictures, for the record and its read acknowledgement. */
  text: string;
  images?: SessionImage[];
  /** The order its owner gave the prompt, which its read names. */
  order?: string;
  read: boolean;
  /** Asked to stop; with words, the turn reports them as its failure. */
  cancel?: { cut?: string };
  ended: Set<string>;
  started: Set<string>;
};
type Turn = { kind: "idle" } | Running;

export class CursorAgentSession implements ModelSession {
  readonly controlProfile = CURSOR_AGENT_CREW_PROFILE;
  private id: string | undefined;
  private live: Live | undefined;
  private attaching: Promise<Live> | undefined;
  private turn: Turn = { kind: "idle" };
  private life: "open" | "disposed" = "open";
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private held: string[] = [];
  private record: AcpRecord | undefined;
  private model: OfferedModel | undefined;
  /** The model the owner was last told of. */
  private said: string | undefined;
  private instructions: ServedInstructions | undefined;
  /** The instructions the conversation holds already: a fresh one holds none. */
  private instructionsHeld = false;
  /** A reopened conversation replays its updates, which are no part of a turn. */
  private loading = false;
  private staging: StagingFolder | undefined;
  /** The runbook skills staged beside the record, by name and folder. */
  private runbookSkills: { name: string; dir: string }[] = [];
  private afterSettle: (() => void)[] = [];
  private readonly toolServer: AcpToolServer;
  private readonly own: ReadonlySet<string>;
  /** The shell commands the program runs for the agent, for the audit stream alone. */
  private readonly shells: ShellCalls;
  /** Answers each permission question the program asks (docs/action-gate.md, "Cursor"). */
  private readonly gate: CrewGate;
  private readonly retirement: { promise: Promise<void>; resolve: () => void };
  /** Aborted by `dispose`, which ends a start of the program under way at once. */
  private readonly ending = new AbortController();

  private constructor(
    private readonly spec: SessionSpec,
    private readonly recordDir: string,
    private resumeId: string | undefined,
    private readonly deps: CursorAgentSessionDeps,
  ) {
    this.toolServer = new AcpToolServer(spec.tools, servedTool);
    this.own = new Set(spec.tools.map((tool) => tool.name));
    this.shells = new ShellCalls({ workingCopy: spec.cwd });
    this.gate = new CrewGate(() => ({ ...this.spec, sessionId: this.id }), GROK_GATE);
    this.instructions = spec.instructions.served;
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    this.retirement = { promise, resolve };
  }

  /** Opens a crewmate's conversation: the program started, the conversation new or reopened. */
  static async open(spec: SessionSpec, deps: CursorAgentSessionDeps): Promise<CursorAgentSession> {
    if (spec.shape.turns !== "rolling" || spec.builtins === "none") {
      throw new Error(CURSOR_AGENT_WORDS.noOneShot);
    }
    const record = spec.shape.record;
    const resumeId =
      record.resume?.backend === "cursor-agent" ? record.resume.sessionId : undefined;
    const session = new CursorAgentSession(spec, record.dir, resumeId, deps);
    const stop = () => session.dispose();
    deps.stopOpening?.addEventListener("abort", stop, { once: true });
    try {
      if (deps.stopOpening?.aborted) throw new Error(CURSOR_AGENT_WORDS.ended);
      await session.stageSkills();
      await session.attach();
      if (session.ending.signal.aborted) throw new Error(CURSOR_AGENT_WORDS.ended);
    } catch (caught) {
      session.dispose();
      if (caught instanceof CursorAgentRefusal && caught.cutOff) session.noteCutOff(caught.cutOff);
      throw caught;
    } finally {
      deps.stopOpening?.removeEventListener("abort", stop);
    }
    return session;
  }

  private get openWaitMs(): number {
    return this.deps.openWaitMs ?? OPEN_WAIT_MS;
  }

  private get platform(): NodeJS.Platform {
    return this.deps.platform ?? hostPlatform();
  }

  get sessionId(): string {
    return this.id ?? "";
  }

  resume(): SessionResume | undefined {
    return this.id ? { backend: "cursor-agent", sessionId: this.id } : undefined;
  }

  recordPath(): string | undefined;
  recordPath(options: { refresh?: boolean }): string | undefined;
  recordPath(): string | undefined {
    return this.record?.path;
  }

  modelRef(): { provider: string; id: string } | undefined {
    return this.model ? { provider: CURSOR_AGENT_PROVIDER_ID, id: this.model.id } : undefined;
  }

  modelLabel(): string | undefined {
    return this.model?.name;
  }

  isStreaming(): boolean {
    return this.turn.kind !== "idle";
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  shellCommands(listener: (body: ShellAuditBody) => void): () => void {
    return this.shells.listen(listener);
  }

  prompt(text: string, images?: SessionImage[], order?: string): Promise<void> {
    if (this.life !== "open") return Promise.reject(new Error(CURSOR_AGENT_WORDS.ended));
    if (this.isStreaming()) return Promise.reject(new Error(CURSOR_AGENT_WORDS.busy));
    return new Promise<void>((resolve) => {
      const turn: Running = {
        kind: "running",
        resolve,
        text,
        ...(images?.length ? { images } : {}),
        ...(order ? { order } : {}),
        read: false,
        ended: new Set(),
        started: new Set(),
      };
      this.turn = turn;
      void this.run(turn, text, images);
    });
  }

  /** Every steer waits for the next turn: it is given back undelivered (`takeUndeliveredSteers`). */
  steer(text: string): Promise<void> {
    if (this.life !== "open") return Promise.reject(new Error(CURSOR_AGENT_WORDS.ended));
    this.held.push(text);
    return Promise.resolve();
  }

  takeUndeliveredSteers(): string[] {
    const held = this.held;
    this.held = [];
    return held;
  }

  /** The program's own thinking level stands; a crewmate's is never changed per turn. */
  setThinkingLevel(): void {}

  reasoning(): Reasoning | undefined {
    return undefined;
  }

  serveInstructions(instructions: ServedInstructions): void {
    if (instructions.sha === this.instructions?.sha) return;
    this.instructions = instructions;
    this.instructionsHeld = false;
  }

  takeRenewal(): undefined {
    return undefined;
  }

  servedState(): ServedState | undefined {
    return undefined;
  }

  async abort(failure?: string): Promise<void> {
    const turn = this.turn;
    if (turn.kind !== "running") return;
    turn.cancel = { cut: failure ?? turn.cancel?.cut };
    const live = this.live;
    // Still reopening the conversation: no prompt has gone, so the turn ends
    // stopped now, and the opening carries on for the next turn.
    if (!live) {
      this.finish(turn, { cancelled: true });
      return;
    }
    live.acp.notify("session/cancel", { sessionId: live.sessionId });
    const timer = setTimeout(() => {
      // The program did not end the turn: stop it, and its exit ends the turn.
      if (this.turn === turn && this.live === live) void live.acp.close(500);
    }, this.deps.cancelGraceMs ?? CANCEL_GRACE_MS);
    timer.unref?.();
  }

  async detach(): Promise<void> {
    if (this.isStreaming()) await new Promise<void>((done) => this.afterSettle.push(done));
    const live = this.live;
    this.live = undefined;
    await live?.acp.close();
  }

  dispose(): void {
    if (this.life === "disposed") return;
    this.life = "disposed";
    this.ending.abort();
    const turn = this.turn;
    if (turn.kind === "running") this.finish(turn, { error: CURSOR_AGENT_WORDS.ended });
    const live = this.live;
    this.live = undefined;
    this.staging?.release();
    this.shells.close();
    void (async () => {
      await this.attaching?.catch(() => undefined);
      await Promise.all([live?.acp.close(), this.live?.acp.close(), this.toolServer.stop()]);
      this.retirement.resolve();
    })();
  }

  closed(): Promise<void> {
    return this.retirement.promise;
  }

  // ---- the program ------------------------------------------------------------

  private attach(): Promise<Live> {
    if (this.live) return Promise.resolve(this.live);
    this.attaching ??= this.connect().finally(() => {
      this.attaching = undefined;
    });
    return this.attaching;
  }

  private async connect(): Promise<Live> {
    const env = withTaskShell(hostEnv(), this.spec.shell);
    const program = (this.deps.program ?? defaultGrokProgram)(env);
    if (!program) throw new Error(CURSOR_AGENT_WORDS.missing);
    const home =
      this.spec.binding.backend === "cursor-agent"
        ? this.deps.accountHome(this.spec.binding.accountId)
        : undefined;
    if (!home || !hasCursorAgentTokenFile(home)) throw signedOut();
    ensureCursorAgentHome(home);
    const launchEnv = cursorAgentEnv(env, home, this.platform);
    // The account's shell gives the crewmate's commands the person's home,
    // as this session's environment names it.
    const shell = ensureCursorAgentShell(home, env, this.platform);
    if (shell) launchEnv.SHELL = shell;
    const isolation = await checkIsolation({
      program,
      env: launchEnv,
      cwd: this.spec.cwd,
      ...(this.deps.isolationWaitMs !== undefined ? { waitMs: this.deps.isolationWaitMs } : {}),
      signal: this.ending.signal,
    });
    this.deps.observe?.({ inspected: isolation });
    if (this.ending.signal.aborted) throw new Error(CURSOR_AGENT_WORDS.ended);
    if (isolation.outcome === "found") {
      throw new Error(CURSOR_AGENT_WORDS.notIsolated(isolation.found));
    }
    if (isolation.outcome === "unchecked") {
      // i18n-exempt: a log line for developers
      this.note(`the program did not say what it would load: ${isolation.why}`);
      throw new Error(CURSOR_AGENT_WORDS.unchecked);
    }
    const observe = this.deps.observe;
    const acp: AcpConnection = new AcpConnection(
      {
        command: program.command,
        // The program's own web search and fetch follow no row of the app's
        // Web search list, so they go whenever the app takes the provider's
        // search away (docs/web-search.md); the flag is the program's, read
        // before its subcommand.
        args: [
          ...program.args,
          ...(this.spec.providerSearch === false ? ["--disable-web-search"] : []),
          "agent",
          "--no-leader",
          "stdio",
        ],
        cwd: this.spec.cwd,
        env: launchEnv,
      },
      (method, params) => this.answerRequest(method, params),
      GROK_ACP_WORDS,
      observe && ((seen) => observe({ pid: acp.pid ?? 0, ...serversHidden(seen) })),
    );
    acp.onNotification((method, params) => this.onNotification(acp, method, params));
    acp.onExit(() => this.onExit(acp));
    // Ended mid-start, the program stops now rather than once the exchange
    // under way answers or runs out its wait.
    const end = () => void acp.close(500);
    this.ending.signal.addEventListener("abort", end, { once: true });
    try {
      return await this.handshake(acp);
    } catch (caught) {
      await acp.close(500);
      if (this.ending.signal.aborted) throw new Error(CURSOR_AGENT_WORDS.ended);
      // Any startup exchange may answer that the sign-in is gone.
      if (caught instanceof AcpError && caught.code === ACP_AUTH_REQUIRED) throw signedOut();
      throw caught;
    } finally {
      this.ending.signal.removeEventListener("abort", end);
    }
  }

  private async handshake(acp: AcpConnection): Promise<Live> {
    let init: unknown;
    try {
      init = await this.opening(() =>
        acp.request(
          "initialize",
          {
            protocolVersion: ACP_PROTOCOL_VERSION,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
            },
            clientInfo: {
              name: "infinitary",
              title: "Infinitary",
              version: this.deps.clientVersion,
            },
          },
          this.openWaitMs,
        ),
      );
    } catch (caught) {
      // A program with no `agent stdio` mode exits on the unknown command.
      if (!acp.alive && !(caught instanceof AcpTimeout)) throw new Error(CURSOR_AGENT_WORDS.old);
      throw caught;
    }
    const info = isRecord(init) ? init : {};
    const meta = isRecord(info._meta) ? info._meta : {};
    const agentInfo = isRecord(info.agentInfo) ? info.agentInfo : {};
    const version = versionOf(meta.agentVersion) ?? versionOf(agentInfo.version);
    if (!version || !versionAtLeast(version, GROK_OLDEST_SERVED)) {
      throw new Error(CURSOR_AGENT_WORDS.old);
    }
    // The program names the MCP servers it loaded on its own; the app gave it
    // none. With no such report the program check alone answers for them
    // (`checkIsolation`); a report that is no list says nothing it can trust.
    if (meta.mcpServers !== undefined && !Array.isArray(meta.mcpServers)) {
      throw new Error(CURSOR_AGENT_WORDS.unchecked);
    }
    const ownServers = Array.isArray(meta.mcpServers) ? meta.mcpServers : [];
    if (ownServers.length > 0) {
      throw new Error(
        CURSOR_AGENT_WORDS.notIsolated(
          ownServers.map((server, index) => entryLabel(server, "mcpServers", index)),
        ),
      );
    }
    const capabilities = isRecord(info.agentCapabilities) ? info.agentCapabilities : {};
    const mcp = isRecord(capabilities.mcpCapabilities) ? capabilities.mcpCapabilities : {};
    if (mcp.http !== true) throw new Error(CURSOR_AGENT_WORDS.noTools);
    const address = await this.opening(() => this.toolServer.start());
    const mcpServers = [{ type: "http", ...address }];
    const cwd = this.spec.cwd;
    let opened: unknown;
    let sessionId: string | undefined;
    // The recorded conversation when the session opens, its own after the
    // program stops. A reopened one gets the instructions again on its first
    // prompt: nothing this session sent is in it yet (`instructionsHeld`).
    // Only the opening may fall back to a new conversation, since its owner
    // reads the changed resume token and carries the recorded one over
    // (`CrewSessions`); a new one in place of the session's own would
    // carry none of its work.
    const reconnecting = this.resumeId === undefined && this.id !== undefined;
    const reopen = this.resumeId ?? this.id;
    if (reopen) {
      const sessions = isRecord(capabilities.sessionCapabilities)
        ? capabilities.sessionCapabilities
        : {};
      const method =
        sessions.resume !== undefined && sessions.resume !== null
          ? "session/resume"
          : capabilities.loadSession === true
            ? "session/load"
            : undefined;
      if (method) {
        this.loading = method === "session/load";
        try {
          opened = await this.opening(() =>
            acp.request(method, { sessionId: reopen, cwd, mcpServers }, this.openWaitMs),
          );
          sessionId = reopen;
        } catch (caught) {
          if (caught instanceof AcpError && caught.code === ACP_AUTH_REQUIRED) throw signedOut();
          if (!acp.alive || this.ending.signal.aborted) throw caught;
          // i18n-exempt: a log line for developers
          this.note(`the program could not reopen conversation ${reopen}`);
        } finally {
          this.loading = false;
        }
      } else {
        // i18n-exempt: a log line for developers
        this.note("the program reopens no conversation");
      }
      this.resumeId = undefined;
    }
    if (!sessionId) {
      if (reconnecting) throw new Error(CURSOR_AGENT_WORDS.notReopened);
      opened = await this.opening(() =>
        acp.request("session/new", { cwd, mcpServers }, this.openWaitMs),
      );
      sessionId = isRecord(opened) && typeof opened.sessionId === "string" ? opened.sessionId : "";
      // i18n-exempt: an Error's raw text, as Antigravity's
      if (!sessionId) throw new Error("Grok Build opened no conversation.");
      this.instructionsHeld = false;
    }
    const live: Live = { acp, sessionId };
    await this.chooseModel(live, opened);
    // Told of the models offered or served, the owner may have ended the session.
    if (this.ending.signal.aborted) throw new Error(CURSOR_AGENT_WORDS.ended);
    if (this.id !== sessionId || !this.record) {
      this.id = sessionId;
      this.record = new AcpRecord(
        AcpRecord.pathIn(this.recordDir, sessionId),
        sessionId,
        cwd,
        this.deps.now,
      );
    }
    if (this.spec.shape.turns === "rolling") this.record.stamp(this.spec.shape.record.stamp);
    this.live = live;
    return live;
  }

  /**
   * One exchange of a start under way. A session ended before it, or while
   * it ran, goes no further, so an answer that comes in while the program
   * is being closed opens no conversation and leaves no live session or
   * record behind.
   */
  private async opening<T>(exchange: () => Promise<T>): Promise<T> {
    if (this.ending.signal.aborted) throw new Error(CURSOR_AGENT_WORDS.ended);
    const answer = await exchange();
    if (this.ending.signal.aborted) throw new Error(CURSOR_AGENT_WORDS.ended);
    return answer;
  }

  /**
   * The model the conversation runs on, set once per attachment: the one
   * the crewmate was placed on, among those the program offers this
   * sign-in; with none placed, the one the conversation runs on now. The
   * model the program's answer names is the one the turn runs on, and any
   * other sends no work.
   */
  private async chooseModel(live: Live, opened: unknown): Promise<void> {
    const choice = modelChoiceOf(opened);
    const offered = choice.offered.filter(isServedCursorAgentModel);
    if (offered.length > 0 && this.spec.binding.backend === "cursor-agent") {
      this.deps.onOffered?.(this.spec.binding.accountId, offered);
    }
    const wanted =
      this.spec.model?.id ??
      this.model?.id ??
      (choice.current && choice.current !== "default" ? choice.current : offered[0]?.id);
    if (!wanted) throw new Error(CURSOR_AGENT_WORDS.unconfirmed("default"));
    if (offered.length > 0 && !offered.some((model) => model.id === wanted)) {
      throw new Error(CURSOR_AGENT_WORDS.notOffered(wanted));
    }
    let current = choice.current;
    if (current !== wanted) {
      const reply = await this.opening(() =>
        live.acp.request(
          "session/set_config_option",
          { sessionId: live.sessionId, configId: choice.configId ?? "model", value: wanted },
          this.openWaitMs,
        ),
      );
      current = modelChoiceOf(reply).current;
    }
    if (current !== wanted) throw new Error(CURSOR_AGENT_WORDS.unconfirmed(wanted));
    this.serve(offered.find((model) => model.id === wanted) ?? { id: wanted, name: wanted });
  }

  /** The model the conversation runs on now, said to the owner inside a turn. */
  private serve(model: OfferedModel): void {
    this.model = model;
    if (this.turn.kind === "running") this.sayModel();
  }

  /** Says the model when it is news: its first turn, and every change after it. */
  private sayModel(): void {
    const model = this.model;
    if (!model || model.id === this.said) return;
    this.said = model.id;
    this.emit({
      type: "model_served",
      model: { provider: CURSOR_AGENT_PROVIDER_ID, id: model.id },
    });
  }

  private async answerRequest(method: string, params: unknown): Promise<unknown> {
    if (method === "session/request_permission" && isRecord(params)) {
      const options = Array.isArray(params.options) ? params.options.filter(isRecord) : [];
      // A check's bound refuses first, so a call it never named asks no gate.
      if (this.deps.permits && !this.deps.permits(isRecord(params.toolCall) ? params.toolCall : {}))
        return pickOption(options, "reject_once");
      return this.gate.answer(params.toolCall, options);
    }
    // i18n-exempt: an Error's raw text, as Antigravity's
    throw new AcpError(-32601, `Infinitary does not answer ${method}.`);
  }

  private onExit(acp: AcpConnection): void {
    if (this.live?.acp !== acp) return;
    this.live = undefined;
    const turn = this.turn;
    if (turn.kind === "running") {
      this.finish(turn, { error: acp.stoppedText() });
    }
  }

  private onNotification(acp: AcpConnection, method: string, params: unknown): void {
    if (method !== "session/update" || !isRecord(params) || this.loading) return;
    if (this.live?.acp !== acp || params.sessionId !== this.live.sessionId) return;
    const turn = this.turn;
    const raw = isRecord(params.update) ? params.update : undefined;
    if (!raw) return;
    if (
      raw.sessionUpdate === "config_option_update" ||
      raw.sessionUpdate === "current_model_update"
    ) {
      this.noteModel(raw);
      return;
    }
    if (turn.kind !== "running" || !this.record) return;
    const update = grokToolView(raw);
    const taskId = this.spec.owner;
    if (
      update.sessionUpdate === "agent_message_chunk" ||
      update.sessionUpdate === "agent_thought_chunk" ||
      update.sessionUpdate === "tool_call"
    ) {
      // Asked to stop, the turn takes no more of the model's answer.
      if (turn.cancel) return;
    }
    // Only the model's own answer - words, thinking or a call - shows it took the prompt.
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const text = contentText(update.content);
        if (!text) return;
        this.read(turn);
        this.record.text(text);
        this.emit({ type: "assistant_delta", taskId, text });
        return;
      }
      case "agent_thought_chunk": {
        const text = contentText(update.content);
        if (!text) return;
        this.read(turn);
        this.record.thinking(text);
        this.emit({ type: "thinking_delta", taskId, text });
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        const callId = typeof update.toolCallId === "string" ? update.toolCallId : "";
        if (!callId) return;
        if (!turn.started.has(callId)) {
          // An update for a call the model never began is no answer to this prompt.
          if (update.sessionUpdate !== "tool_call") return;
          this.read(turn);
          turn.started.add(callId);
          const toolName = toolNameOf(update, this.own);
          this.record.toolCall(callId, toolName, toolArgsOf(update));
          this.emit({ type: "tool_start", taskId, callId, toolName });
        }
        this.noteShell(update);
        // The person's after-call hooks read the call as the program last named it.
        if (typeof raw.kind === "string") this.gate.began(callId, raw);
        if (
          (update.status === "completed" || update.status === "failed") &&
          !turn.ended.has(callId)
        ) {
          turn.ended.add(callId);
          const isError = update.status === "failed";
          const toolName = this.record.toolNameOf(callId);
          this.record.toolResult(callId, grokResultText(update), isError);
          this.shells.ended(callId, isError);
          this.emit({ type: "tool_end", taskId, callId, toolName, isError });
          // The model's next request follows the tool's answer.
          this.emit({ type: "request_started" });
          this.gate.ended(callId, grokResultText(update), () => this.turn === turn && this.abort());
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * A command the program runs for the agent, read from its own `execute`
   * call (`run_terminal_command`), so a shell prefix of the person's own
   * cannot hide it: `rawInput.command` and `description` from the first
   * update naming the call's kind, which 2.0.15 sends before it asks leave
   * to run it, and the exit code its finished call carries in
   * `rawOutput.exit_code`.
   */
  private noteShell(call: Record<string, unknown>): void {
    const callId = typeof call.toolCallId === "string" ? call.toolCallId : "";
    if (!callId || call.kind !== "execute") return;
    const input = isRecord(call.rawInput) ? call.rawInput : {};
    if (typeof input.command === "string") {
      this.shells.started(callId, {
        command: input.command,
        ...(typeof input.cwd === "string" ? { cwd: input.cwd } : {}),
        ...(typeof input.description === "string" ? { description: input.description } : {}),
      });
    }
    const output = isRecord(call.rawOutput) ? call.rawOutput : undefined;
    if (output && "exit_code" in output) {
      const code = output.exit_code;
      this.shells.answered(callId, {
        exitCode: typeof code === "number" && Number.isInteger(code) ? code : null,
      });
    }
  }

  /** The program said which model answers now. */
  private noteModel(update: Record<string, unknown>): void {
    const current =
      update.sessionUpdate === "current_model_update"
        ? typeof update.currentModelId === "string"
          ? update.currentModelId
          : undefined
        : modelChoiceOf({ configOptions: update.configOptions }).current;
    if (!current || current === this.model?.id) return;
    const named = modelChoiceOf({ configOptions: update.configOptions }).offered.find(
      (model) => model.id === current,
    );
    this.serve(named ?? { id: current, name: current });
  }

  // ---- a turn -----------------------------------------------------------------

  private async run(turn: Running, text: string, images?: SessionImage[]): Promise<void> {
    let live: Live;
    try {
      live = await this.attach();
    } catch (caught) {
      this.fail(turn, caught);
      return;
    }
    if (this.turn !== turn) return;
    if (turn.cancel) {
      this.finish(turn, { cancelled: true });
      return;
    }
    const blocks: Record<string, unknown>[] = [];
    const lead = this.instructionsHeld ? undefined : this.instructionsText();
    if (lead) blocks.push({ type: "text", text: lead });
    blocks.push(...this.gate.words());
    blocks.push(...promptBlocks(text, images));
    this.emit({ type: "request_started" });
    this.sayModel();
    let answer: unknown;
    try {
      answer = await live.acp.request("session/prompt", {
        sessionId: live.sessionId,
        prompt: blocks,
      });
    } catch (caught) {
      if (this.turn === turn && !live.acp.alive) {
        this.finish(turn, { error: live.acp.stoppedText() });
        return;
      }
      this.fail(turn, caught);
      return;
    }
    if (lead) this.instructionsHeld = true;
    if (this.turn !== turn) return;
    this.settle(turn, answer);
  }

  /** Ends a turn on the program's answer to its prompt. */
  private settle(turn: Running, answer: unknown): void {
    const stop = isRecord(answer) ? answer.stopReason : undefined;
    const usage = grokUsageOf(answer);
    switch (stop) {
      case "end_turn":
        this.read(turn);
        this.finish(turn, { usage });
        return;
      case "cancelled":
        this.finish(turn, { usage, cancelled: true });
        return;
      default:
        // A limit the model reached answered the prompt; an answer with no stop reason says nothing.
        if (typeof stop === "string") this.read(turn);
        this.finish(turn, {
          usage,
          error: CURSOR_AGENT_WORDS.turnLimit(typeof stop === "string" ? stop : undefined),
          length: true,
        });
        return;
    }
  }

  private fail(turn: Running, caught: unknown): void {
    if (caught instanceof AcpError && caught.code === ACP_AUTH_REQUIRED) caught = signedOut();
    const cutOff = caught instanceof CursorAgentRefusal ? caught.cutOff : undefined;
    // A stopped turn ends with no failure of its own, and an ended one is
    // past carrying any, so the account's cut-off is kept apart from it.
    if (cutOff && (this.turn !== turn || turn.cancel)) this.noteCutOff(cutOff);
    const message = caught instanceof Error ? caught.message : String(caught);
    this.finish(turn, { error: message, ...(cutOff ? { cutOff } : {}) });
  }

  /** A cut-off no failed turn carries, kept for the account (`onCutOff`). */
  private noteCutOff(cutOff: CutOff): void {
    if (this.spec.binding.backend === "cursor-agent") {
      this.deps.onCutOff?.(this.spec.binding.accountId, cutOff);
    }
  }

  /** One exit for a turn: its record, its failure if any, its end and its closing words. */
  private finish(
    turn: Running,
    ending: {
      usage?: FmUsage;
      error?: string;
      cutOff?: CutOff;
      cancelled?: boolean;
      length?: boolean;
    },
  ): void {
    if (this.turn !== turn) return;
    // A turn asked to stop ends stopped, whatever the program answered or
    // however it exited while the cancel was on the way; the host's own cut
    // (a limit) is then its failure.
    const cut = turn.cancel?.cut;
    const end: typeof ending & { cut?: string } = turn.cancel
      ? { usage: ending.usage, cancelled: true, cut }
      : ending;
    this.turn = { kind: "idle" };
    const taskId = this.spec.owner;
    const text = this.record?.openText().trim() || undefined;
    const failure = end.cancelled ? end.cut : end.error;
    this.record?.end(
      end.cancelled ? "aborted" : end.length ? "length" : failure ? "error" : "stop",
      this.modelRef(),
      failure,
    );
    if (failure !== undefined) {
      this.emit({
        type: "turn_failed",
        taskId,
        error: failure,
        ...(end.cutOff ? { cutOff: end.cutOff } : {}),
      });
    }
    this.emit({ type: "turn_end", taskId, ...(end.usage ? { usage: end.usage } : {}) });
    this.emit({ type: "turn_closed", ...(failure === undefined && text ? { text } : {}) });
    turn.resolve();
    const waiting = this.afterSettle;
    this.afterSettle = [];
    for (const done of waiting) done();
  }

  /** The model answered the turn's prompt: its record entry is written, and its read told. */
  private read(turn: Running): void {
    if (turn.read) return;
    turn.read = true;
    const entry = this.record?.user(turn.text, turn.images);
    this.emit({
      type: "input_read",
      textSha256: createHash("sha256").update(turn.text).digest("hex"),
      ...(entry && this.id ? { entry: `id:${this.id}/${entry}` } : {}),
      ...(turn.order ? { order: turn.order } : {}),
    });
  }

  // ---- instructions -----------------------------------------------------------

  /**
   * The app's instructions as the head of a prompt: the role's base, the
   * served text, the working copy's own instruction file, read now, the
   * person's own instructions under the personal opt-in, and the skills, as
   * Antigravity's crewmates are given them.
   */
  private instructionsText(): string {
    return crewInstructionsText({
      spec: this.spec,
      served: this.instructions,
      notes: [],
      home: this.deps.home,
      runbookSkills: this.runbookSkills,
    });
  }

  /**
   * The runbook skills a crewmate's instructions name, written beside its
   * record, and listed for its model with where each one's SKILL.md is.
   */
  private async stageSkills(): Promise<void> {
    const skills = this.spec.runbookSkills;
    if (!skills || skills.length === 0) return;
    this.staging = await claimStagingFolder(this.recordDir);
    this.runbookSkills = await stageRunbookSkills(skills, join(this.staging.dir, "runbook-skills"));
  }

  private note(line: string): void {
    this.deps.log?.(`[${this.spec.owner}] ${line}`);
  }

  private emit(event: SessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

/** One tool as the app serves it to the program: its name, description and whole schema. */
function servedTool(tool: BoundTool): AcpServedTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as unknown as { type: "object" },
  };
}

/**
 * A call as the shared readers take it (`toolNameOf`, `toolArgsOf`): the
 * program wraps a call of an MCP tool in its own `use_tool`, naming the
 * tool and its input in `tool_name` and `tool_input`, so the call reads as
 * that tool with that input.
 */
export function grokToolView(update: Record<string, unknown>): Record<string, unknown> {
  const raw = isRecord(update.rawInput) ? update.rawInput : undefined;
  if (typeof raw?.tool_name !== "string") return update;
  return {
    ...update,
    title: raw.tool_name,
    rawInput: { name: raw.tool_name, arguments: isRecord(raw.tool_input) ? raw.tool_input : {} },
  };
}

/**
 * The words a finished call answered with: the program hands an MCP tool's
 * answer back as `rawOutput.output`, one field naming how it went
 * (`OkayOutput`) and holding the words; anything else reads as the shared
 * reader reads it.
 */
export function grokResultText(update: Record<string, unknown>): string {
  const raw = isRecord(update.rawOutput) ? update.rawOutput : undefined;
  const output = isRecord(raw?.output) ? raw.output : undefined;
  if (output) {
    const words = Object.values(output).filter((value) => typeof value === "string");
    if (words.length === 1) return words[0] as string;
  }
  return toolResultText(update);
}

/**
 * A prompt answer's usage (`_meta.usage`). The program counts the input it
 * read from the cache and wrote to it inside its input count, which the
 * app's usage counts apart, so input is what is left after both.
 */
export function grokUsageOf(answer: unknown): FmUsage | undefined {
  const meta = isRecord(answer) && isRecord(answer._meta) ? answer._meta : undefined;
  const usage = isRecord(meta?.usage) ? meta.usage : undefined;
  if (!usage) return undefined;
  const count = (key: string) =>
    typeof usage[key] === "number" && Number.isFinite(usage[key])
      ? (usage[key] as number)
      : undefined;
  const input = count("inputTokens");
  const output = count("outputTokens");
  const cacheRead = count("cachedReadTokens");
  const cacheWrite = count("cacheCreationTokens");
  const reasoning = count("reasoningTokens");
  const read: FmUsage = {};
  if (input !== undefined) read.input = Math.max(0, input - (cacheRead ?? 0) - (cacheWrite ?? 0));
  if (output !== undefined) read.output = output;
  if (cacheRead !== undefined) read.cacheRead = cacheRead;
  if (cacheWrite !== undefined) read.cacheWrite = cacheWrite;
  if (reasoning !== undefined) read.reasoning = reasoning;
  return Object.keys(read).length > 0 ? read : undefined;
}

/**
 * A message as the observer sees it: each server the app gives the program
 * with its header values shown only as present, and each server the program
 * says it loaded on its own by its label alone (`entryLabel`), as the
 * refusal names it, never with what it holds; a report of them that is no
 * list is kept as unreadable.
 */
function serversHidden(seen: AcpSeen): AcpSeen {
  const message = "to" in seen ? seen.to : seen.from;
  let hidden = message;
  const params = isRecord(message.params) ? message.params : undefined;
  if (params && Array.isArray(params.mcpServers)) {
    const mcpServers = params.mcpServers.map((server: unknown) =>
      isRecord(server) && Array.isArray(server.headers)
        ? {
            ...server,
            headers: server.headers.map((header: unknown) =>
              isRecord(header) ? { ...header, value: "(present)" } : header,
            ),
          }
        : server,
    );
    hidden = { ...hidden, params: { ...params, mcpServers } };
  }
  const result = isRecord(message.result) ? message.result : undefined;
  const meta = result && isRecord(result._meta) ? result._meta : undefined;
  if (result && meta && meta.mcpServers !== undefined) {
    const mcpServers = Array.isArray(meta.mcpServers)
      ? meta.mcpServers.map((server: unknown, index: number) =>
          entryLabel(server, "mcpServers", index),
        )
      : "(unreadable)";
    hidden = { ...hidden, result: { ...result, _meta: { ...meta, mcpServers } } };
  }
  if (hidden === message) return seen;
  return "to" in seen ? { to: hidden } : { from: hidden };
}

function signedOut(): CursorAgentRefusal {
  return new CursorAgentRefusal(CURSOR_AGENT_WORDS.signedOut, { class: "signed_out" });
}
