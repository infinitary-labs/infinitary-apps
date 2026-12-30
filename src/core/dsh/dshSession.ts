import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ShellAuditBody } from "@shared/auditEvents";
import type { FmUsage } from "@shared/events";
import type { TObject } from "typebox";
import { hostEnv } from "../hostEnv";
import type { BashOutcome } from "../jobs/jobManager";
import type { ServedInstructions, ServedState } from "../orchestrator/seat";
import { DshSdkConnection, dshRouteOf, dshSdkCommand } from "../pi/dshBridge";
import { type DshCodingTool, dshCodingTools } from "../pi/dshCodingTools";
import type {
  ControlProfile,
  ModelSession,
  SessionEvent,
  SessionImage,
  SessionResume,
  SessionSpec,
  ThinkingLevel,
} from "../session/session";
import { ShellCalls } from "../session/shellCalls";
import { type BoundTool, boundTool } from "../session/tools";
import { bareToolName } from "../storage/sessionReader";
import { gateDshTools } from "./dshGatedTools";
import { dshPatchText } from "./dshPatch";
import { DshRecord } from "./dshRecord";
import { DshToolServer } from "./dshToolServer";

/**
 * One Infinitary session served by a DeepSeek Harness runtime
 * (`dsh --profile sdk`), over the DSH SDK's stdio JSON-RPC protocol
 * (`dsh-sdk-protocol`, as the `dsh` model provider uses: `src/core/pi/dshBridge.ts`).
 *
 * The app owns the session's role and its surface:
 * - The prompt is the role's own (`spec.instructions`), written into the
 *   runtime's generated `--patch` as the persona prefix with DSH's harness
 *   identity and runtime context off (`dshPatch.ts`).
 * - The tools are the spec's bound tools (and, with `builtins: "coding"`,
 *   the app's gated coding set), served to DSH over loopback MCP
 *   (`DshToolServer`) as `mcp__infinitary__<name>`. DSH's own host-plane
 *   tools are turned off in the same patch, since they have no pre-call
 *   hook of ours: the action gate, the person's hooks and the edit
 *   notifications run behind every bridged call (`dshGatedTools.ts`).
 * - The record is the app's own, in the Pi dialect (`dshRecord.ts`); DSH's
 *   own session store is never read.
 *
 * DSH's SDK has no cancel and no mid-turn steer RPC: `abort` stops the
 * runtime process (a prompt's own failure words are reported first), and a
 * `steer` goes in as a DSH follow-up (`session/query`), which DSH runs as
 * the next turn of the same prompt before the session turns idle. A changed
 * served text or effort reattaches the next prompt to a fresh runtime with a
 * new patch, resuming the same DSH session (`session/resume`).
 */

/** What the DSH backend can honestly deliver. */
export const DSH_CONTROL_PROFILE: ControlProfile = {
  steer: "native",
  interruptGranularity: "turn",
  quotaEvents: false,
  // Bash is the host's own event-driven tool (the bridged coding set), so
  // its background jobs live in the job registry.
  backgroundWork: "host",
  failureSignals: "text",
};

/** How long a killed runtime may take to exit before SIGKILL. */
const KILL_GRACE_MS = 2000;

/** The prompt the model is given as the user's turn: the text and its pictures. */
function contentBlocks(text: string, images?: SessionImage[]): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [{ type: "text", text }];
  for (const image of images ?? []) {
    blocks.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  return blocks;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The text of a DSH content block list: its text blocks, joined. */
function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Array<{ type?: string; text?: string }>)
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("");
}

/** One DSH session event's data, loosely typed: only the fields we read. */
type DshEvent = {
  type?: string;
  seq?: number;
  time?: number;
  data?: {
    turn?: number;
    step?: number;
    callId?: string;
    name?: string;
    arguments?: string;
    message?: {
      id?: string;
      role?: string;
      content?: unknown;
      isError?: boolean;
      toolCallId?: string;
      source?: { kind?: string; callId?: string };
    };
    usage?: {
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
    };
    reason?: {
      kind?: string;
      error?: { message?: string; code?: string };
    };
    compactionId?: string;
    error?: string;
  };
};

/** The session's deps: the host's bash runner, a launch override and a clock. */
/** The efforts an Infinitary thinking level names on a DSH route. */
type DshEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type DshSessionDeps = {
  /** The host's event-driven bash (the job manager's `run`). */
  runBash?: (input: {
    ownerId: string;
    command: string;
    cwd: string;
    background?: boolean;
    shell?: SessionSpec["shell"];
    jobEnded?: (end: { jobId: string; exitCode: number | null; durationMs: number }) => void;
  }) => Promise<BashOutcome>;
  /** A stand-in launch, for tests; the DSH runtime from the environment otherwise. */
  launch?: (env: NodeJS.ProcessEnv) => Promise<{ command: string; args: string[] }>;
  /** Where a generated patch file is written; a fresh temp folder otherwise. */
  patchDir?: string;
  /** The environment the DSH runtime starts with; the host's own otherwise. */
  env?: () => NodeJS.ProcessEnv;
  log?: (line: string) => void;
  now?: () => number;
  /** How long a stopped runtime may take to exit before SIGKILL. */
  killGraceMs?: number;
};

type Running = {
  kind: "running";
  resolve: () => void;
  reject: (error: Error) => void;
  text: string;
  order?: string;
  /** Asked to stop; with words, the turn reports them as its failure. */
  cancel?: { failure?: string };
  /** Usage accumulated across the turn's model requests. */
  usage?: FmUsage;
  /** Closing words of the turn's last assistant message. */
  closing?: string;
  /** Whether a turn_failed was already emitted for this turn. */
  failed: boolean;
};

type Turn = { kind: "idle" } | Running;

type Live = {
  connection: DshSdkConnection;
  toolServer: DshToolServer;
  patchDir: string;
  patchPath: string;
  /** The effort the runtime was initialized with. */
  effort: DshEffort | undefined;
  /** What the runtime's patch served as the prompt and instructions sha. */
  promptSha: string;
  offs: (() => void)[];
};

export class DshSession implements ModelSession {
  readonly controlProfile = DSH_CONTROL_PROFILE;
  private id: string;
  private live: Live | undefined;
  private attaching: Promise<Live> | undefined;
  private turn: Turn = { kind: "idle" };
  private life: "open" | "disposed" = "open";
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private readonly shells: ShellCalls;
  private record: DshRecord | undefined;
  private instructions: ServedInstructions | undefined;
  private wantedEffort: DshEffort | undefined;
  private readonly held: string[] = [];
  /** The order each pending input text carries, by its sha256. */
  private readonly orders = new Map<string, string>();
  /** A tool call's name by its DSH call id, for its end. */
  private readonly callNames = new Map<string, string>();
  private readonly retirement: { promise: Promise<void>; resolve: () => void };
  private readonly model: { provider: string; id: string } | undefined;
  /** The effort the live runtime serves, or undefined when DSH keeps its own default. */
  private servedEffort: DshEffort | undefined;
  /** Whether this DSH session already exists in the runtime (so a reconnect resumes it). */
  private created = false;

  private constructor(
    private readonly spec: SessionSpec,
    private readonly deps: DshSessionDeps,
    id: string,
  ) {
    this.id = id;
    this.shells = new ShellCalls({ workingCopy: spec.cwd, now: this.deps.now });
    this.instructions = spec.instructions.served;
    this.wantedEffort = dshEffortOf(spec.thinking.level);
    this.model = spec.model;
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    this.retirement = { promise, resolve };
    if (spec.shape.turns === "rolling") {
      this.record = new DshRecord(
        DshRecord.pathIn(spec.shape.record.dir, id),
        id,
        spec.cwd,
        this.now,
      );
    }
  }

  /**
   * Opens a session: a fresh DSH session id, or the resumed one, with the
   * runtime started, initialized and its session resumed when a record is
   * given.
   */
  static async open(spec: SessionSpec, deps: DshSessionDeps): Promise<DshSession> {
    const record = spec.shape.turns === "rolling" ? spec.shape.record : undefined;
    const resumed = record?.resume?.backend === "dsh" ? record.resume.sessionId : undefined;
    const id = resumed ?? randomUUID();
    const session = new DshSession(spec, deps, id);
    try {
      if (resumed !== undefined) session.created = true;
      await session.attach();
    } catch (error) {
      session.dispose();
      throw error;
    }
    return session;
  }

  private now = (): number => (this.deps.now ?? Date.now)();

  get sessionId(): string {
    return this.id;
  }

  resume(): SessionResume | undefined {
    return this.spec.shape.turns === "rolling" ? { backend: "dsh", sessionId: this.id } : undefined;
  }

  recordPath(): string | undefined;
  recordPath(options: { refresh?: boolean }): string | undefined;
  recordPath(): string | undefined {
    return this.record?.path;
  }

  modelRef(): { provider: string; id: string } | undefined {
    return this.model;
  }

  modelLabel(): string | undefined {
    const model = this.model;
    if (!model) return undefined;
    const route = dshRouteOf(model);
    return route ? `${route.provider}/${route.id}` : model.id;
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
    if (this.life !== "open") return Promise.reject(new Error(ENDED_TEXT));
    if (this.isStreaming()) return Promise.reject(new Error(BUSY_TEXT));
    return new Promise<void>((resolve, reject) => {
      const turn: Running = {
        kind: "running",
        resolve,
        reject,
        text,
        ...(order ? { order } : {}),
        failed: false,
      };
      this.turn = turn;
      void this.run(turn, text, images, order);
    });
  }

  /**
   * Into the running turn: DSH queues the message as a follow-up, read as
   * the next turn before the session turns idle. With no turn running it is
   * held for the owner (`takeUndeliveredSteers`).
   */
  async steer(text: string, images?: SessionImage[], order?: string): Promise<void> {
    if (this.life !== "open") throw new Error(ENDED_TEXT);
    if (!this.isStreaming()) {
      this.held.push(text);
      return;
    }
    if (order) this.orders.set(sha256(text), order);
    const live = await this.attach();
    try {
      await live.connection.request("session/query", {
        sessionId: this.id,
        contentBlocks: contentBlocks(text, images),
      });
      this.created = true;
    } catch (error) {
      if (order) this.orders.delete(sha256(text));
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  takeUndeliveredSteers(): string[] {
    return this.held.splice(0);
  }

  setThinkingLevel(level: ThinkingLevel): void {
    if (!this.spec.thinking.perTurn) return;
    this.wantedEffort = dshEffortOf(level);
  }

  reasoning(): ReturnType<ModelSession["reasoning"]> {
    if (!this.model) return undefined;
    const level = this.servedEffort ?? (this.spec.thinking.level === "off" ? "off" : "default");
    return { level };
  }

  serveInstructions(instructions: ServedInstructions): void {
    if (instructions.sha === this.instructions?.sha) return;
    this.instructions = instructions;
    // The next prompt reattaches to a fresh runtime with the new prompt.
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
    turn.cancel = { ...(failure !== undefined ? { failure } : {}) };
    const live = this.live;
    this.live = undefined;
    if (!live) return;
    // No cancel RPC in the DSH SDK: the runtime process is stopped, and its
    // exit ends the turn.
    await live.connection.kill(this.deps.killGraceMs ?? KILL_GRACE_MS);
    await this.cleanup(live);
  }

  async detach(): Promise<void> {
    if (this.isStreaming()) {
      await new Promise<void>((done) => {
        const unsubscribe = this.subscribe((event) => {
          if (event.type === "turn_closed") {
            unsubscribe();
            done();
          }
        });
      });
    }
    const live = this.live;
    this.live = undefined;
    if (!live) return;
    live.connection.close();
    await live.connection.kill(this.deps.killGraceMs ?? KILL_GRACE_MS);
    await this.cleanup(live);
  }

  dispose(): void {
    if (this.life === "disposed") return;
    this.life = "disposed";
    const turn = this.turn;
    if (turn.kind === "running") {
      this.turn = { kind: "idle" };
      turn.reject(new Error(ENDED_TEXT));
      this.emit({ type: "turn_end", taskId: this.spec.owner });
      this.emit({ type: "turn_closed" });
    }
    const live = this.live;
    this.live = undefined;
    this.shells.close();
    void (async () => {
      await this.attaching?.catch(() => undefined);
      if (live) {
        live.connection.close();
        await live.connection.kill(this.deps.killGraceMs ?? KILL_GRACE_MS);
        await this.cleanup(live);
      }
      this.retirement.resolve();
    })();
  }

  closed(): Promise<void> {
    return this.retirement.promise;
  }

  // ---- the runtime -----------------------------------------------------------

  /**
   * The live runtime, started or restarted as needed: a changed prompt or
   * effort reattaches the next prompt to a fresh runtime with a new patch,
   * resuming the same DSH session (`session/resume`).
   */
  private async attach(): Promise<Live> {
    const live = this.live;
    if (live) {
      const stale =
        live.promptSha !== sha256(this.promptText()) || live.effort !== this.wantedEffort;
      if (!stale) return live;
      this.live = undefined;
      live.connection.close();
      await live.connection.kill(this.deps.killGraceMs ?? KILL_GRACE_MS);
      await this.cleanup(live);
    }
    this.attaching ??= this.connect(this.created).finally(() => {
      this.attaching = undefined;
    });
    return this.attaching;
  }

  private async connect(resume: boolean): Promise<Live> {
    const spec = this.spec;
    const model = spec.model;
    const route = model ? dshRouteOf(model) : undefined;
    if (!route) throw new Error("A DeepSeek Harness session needs a `dsh` model.");
    const tools = this.bridgedTools();
    const toolServer = new DshToolServer(tools);
    const address = await toolServer.start();
    const patchDir = this.deps.patchDir
      ? join(this.deps.patchDir, `${this.id}-${randomUUID()}`)
      : await mkdtemp(join(tmpdir(), "infinitary-dsh-"));
    const patchPath = join(patchDir, "patch.yml");
    await mkdir(patchDir, { recursive: true });
    await writeFile(
      patchPath,
      dshPatchText({ prompt: this.promptText(), server: address }),
      "utf8",
    );
    const env = this.deps.env?.() ?? hostEnv();
    const command = this.deps.launch ? await this.deps.launch(env) : await dshSdkCommand(env);
    const connection = new DshSdkConnection(
      command.command,
      [...command.args, "--patch", patchPath],
      env,
    );
    const offs: (() => void)[] = [];
    offs.push(connection.onNotification((method, params) => this.onNotification(method, params)));
    offs.push(connection.onRequest((method, params) => this.answerRequest(method, params)));
    offs.push(connection.onStderr((line) => this.note(`dsh: ${line}`)));
    void connection.exitedPromise.then(() => this.onExit(connection));
    const effort = this.wantedEffort;
    const live: Live = {
      connection,
      toolServer,
      patchDir,
      patchPath,
      effort,
      promptSha: sha256(this.promptText()),
      offs,
    };
    try {
      const initialize = (withEffort: DshEffort | undefined) =>
        connection.request("initialize", {
          cwd: spec.cwd,
          provider: route.provider,
          model: route.id,
          ...(withEffort ? { reasoningEffort: withEffort } : {}),
          ...(spec.bounds?.request?.maxOutputTokens
            ? { maxTokens: spec.bounds.request.maxOutputTokens }
            : {}),
          approvalRequests: true,
          capabilities: { userQuestions: true },
        });
      try {
        await initialize(effort);
        this.servedEffort = effort;
      } catch (error) {
        // A model the DSH profile declares no reasoning levels for refuses an
        // effort outright; the runtime's own default then serves the turn.
        if (!effort || !/reasoning effort/i.test(error instanceof Error ? error.message : ""))
          throw error;
        await initialize(undefined);
        this.servedEffort = undefined;
      }
      if (resume) {
        await connection.request("session/resume", { sessionId: this.id });
        this.created = true;
      }
    } catch (error) {
      for (const off of offs) off();
      await connection.kill(this.deps.killGraceMs ?? KILL_GRACE_MS);
      await toolServer.stop();
      await this.removePatchDir(patchDir);
      throw error instanceof Error ? error : new Error(String(error));
    }
    this.live = live;
    return live;
  }

  /** The prompt DSH renders: the role's base prompt and the captain's served text. */
  private promptText(): string {
    const base = this.spec.instructions.base;
    const served = this.instructions?.text;
    return served ? `${base}\n\n${served}` : base;
  }

  /** The tools the bridge serves: the spec's own, then the coding set, each gated. */
  private bridgedTools(): BoundTool[] {
    const spec = this.spec;
    const appTools = new Set(spec.tools.map((tool) => tool.name));
    const own = [...spec.tools];
    if (spec.builtins === "coding") {
      const coding = dshCodingTools(spec.cwd, {
        ownerId: spec.owner,
        ...(this.deps.runBash && !spec.fenced
          ? {
              runBash: (input, callId) => {
                return this.runBash({
                  ...input,
                  jobEnded: (end) => this.shells.jobEnded(callId, end),
                }).then((outcome) => {
                  this.shells.answered(
                    callId,
                    outcome.kind === "done"
                      ? { exitCode: outcome.exitCode }
                      : { jobId: outcome.jobId },
                  );
                  return outcome;
                });
              },
            }
          : {}),
        ...(spec.fenced ? { fenced: true as const } : {}),
        ...(spec.shell ? { shell: spec.shell } : {}),
      });
      for (const tool of coding) {
        if (appTools.has(tool.name)) continue;
        own.push(boundCodingTool(tool));
      }
    }
    return gateDshTools(own, {
      cwd: spec.cwd,
      spec,
      appTools,
      sessionId: () => this.id,
    });
  }

  private runBash(input: {
    ownerId: string;
    command: string;
    cwd: string;
    background?: boolean;
    shell?: SessionSpec["shell"];
    jobEnded?: (end: { jobId: string; exitCode: number | null; durationMs: number }) => void;
  }): Promise<BashOutcome> {
    const runBash = this.deps.runBash;
    if (!runBash) throw new Error("No shell is available here.");
    return runBash(input);
  }

  private answerRequest(method: string, _params: unknown): { result: unknown } {
    if (method === "approval/request") {
      const approval = this.spec.approval?.();
      const outcome = approval?.mode === "full" ? "allowed-once" : "rejected";
      return { result: { outcome } };
    }
    if (method === "user-question/ask") return { result: { cancelled: true } };
    return { result: undefined };
  }

  private onExit(connection: DshSdkConnection): void {
    if (this.live?.connection !== connection) return;
    this.live = undefined;
    const turn = this.turn;
    if (turn.kind !== "running") return;
    const failure = turn.cancel
      ? turn.cancel.failure
      : // i18n-exempt: model-facing failure text, never shown to a person
        "The DeepSeek Harness runtime stopped.";
    if (failure !== undefined && !turn.failed) {
      turn.failed = true;
      this.emit({ type: "turn_failed", taskId: this.spec.owner, error: failure });
    }
    this.closeTurn(turn, "aborted");
    this.settleIdle();
  }

  private onNotification(method: string, params: unknown): void {
    if (method === "session.event") {
      const payload = params as { sessionId?: string; event?: DshEvent };
      if (payload.sessionId !== this.id || !payload.event) return;
      this.onEvent(payload.event);
      return;
    }
    if (method === "session.status") {
      const payload = params as { sessionId?: string; status?: string };
      if (payload.sessionId !== this.id) return;
      if (payload.status === "idle") this.settleIdle();
      return;
    }
    if (method === "subagent.started" || method === "subagent.finished") {
      this.emit({ type: "background_work_changed", count: undefined });
    }
  }

  private onEvent(event: DshEvent): void {
    const data = event.data ?? {};
    switch (event.type) {
      case "turn/start": {
        this.emit({ type: "request_started" });
        return;
      }
      case "user/message": {
        // The event's data is the UserMessage itself (`{id, role, content, source}`).
        const message = data as unknown as DshEvent["data"] & {
          source?: { kind?: string };
          content?: unknown;
        };
        if (message?.source?.kind !== "user") return;
        const text = textOfContent(message.content);
        const sha = sha256(text);
        const order = this.orders.get(sha);
        this.orders.delete(sha);
        this.emit({ type: "input_read", textSha256: sha, ...(order ? { order } : {}) });
        this.record?.user(text);
        return;
      }
      case "assistant/message": {
        const content = data.message?.content;
        const blocks = Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];
        let text = "";
        for (const block of blocks) {
          if (block.type === "text" && typeof block.text === "string") {
            text += block.text;
            this.emit({ type: "assistant_delta", taskId: this.spec.owner, text: block.text });
            this.record?.text(block.text);
          } else if (block.type === "reasoning" && typeof block.text === "string") {
            this.emit({ type: "thinking_delta", taskId: this.spec.owner, text: block.text });
            this.record?.thinking(block.text);
          } else if (block.type === "tool-call" && typeof block.id === "string") {
            const name = typeof block.name === "string" ? block.name : "";
            const args = parseArgs(block.arguments);
            this.record?.toolCall(block.id, name, args);
            this.callNames.set(block.id, name);
          }
        }
        if (text) this.noteClosing(text);
        const usage = usageOf(data.usage);
        if (usage) {
          this.addUsage(usage);
          const held =
            (data.usage?.inputTokens ?? 0) +
            (data.usage?.cacheReadTokens ?? 0) +
            (data.usage?.cacheWriteTokens ?? 0);
          if (held > 0) this.spec.onRequestTokens?.(held);
        }
        return;
      }
      case "tool/call": {
        const callId = data.callId;
        const name = data.name ?? "";
        if (!callId) return;
        this.callNames.set(callId, name);
        if (bareToolName(name) === "bash") {
          const args = parseArgs(data.arguments);
          if (typeof args.command === "string") {
            this.shells.started(callId, {
              command: args.command,
              ...(typeof args.description === "string" ? { description: args.description } : {}),
            });
          }
        }
        this.emit({
          type: "tool_start",
          taskId: this.spec.owner,
          callId,
          toolName: bareToolName(name),
        });
        return;
      }
      case "tool/result": {
        const message = data.message;
        const callId = message?.toolCallId ?? message?.source?.callId;
        if (!callId) return;
        const name = this.callNames.get(callId) ?? "";
        const isError = message?.isError === true || data.error !== undefined;
        const text = textOfContent(message?.content);
        this.emit({
          type: "tool_end",
          taskId: this.spec.owner,
          callId,
          toolName: bareToolName(name),
          isError,
        });
        if (bareToolName(name) === "bash") this.shells.ended(callId, isError);
        this.record?.toolResult(callId, text, isError);
        return;
      }
      case "compaction/start": {
        const id = data.compactionId ?? randomUUID();
        this.emit({
          type: "tool_start",
          taskId: this.spec.owner,
          callId: id,
          toolName: "compact_context",
        });
        this.emit({ type: "context_compacted", turn: "unknown" });
        return;
      }
      case "compaction/end": {
        const id = data.compactionId ?? "";
        this.emit({
          type: "tool_end",
          taskId: this.spec.owner,
          callId: id,
          toolName: "compact_context",
          isError: data.error !== undefined,
        });
        return;
      }
      case "turn/end": {
        const reason = data.reason;
        const turn = this.turn;
        if (reason?.kind === "error") {
          // i18n-exempt: model-facing failure text, never shown to a person
          const message = reason.error?.message ?? "The provider returned an error.";
          if (turn.kind === "running" && !turn.failed) {
            turn.failed = true;
            this.emit({ type: "turn_failed", taskId: this.spec.owner, error: message });
          }
          this.closeTurn(turn, "error", message);
        } else if (reason?.kind === "aborted") {
          if (turn.kind === "running" && !turn.failed) {
            turn.failed = true;
            // i18n-exempt: model-facing failure text, never shown to a person
            this.emit({ type: "turn_failed", taskId: this.spec.owner, error: "Turn aborted" });
          }
          this.closeTurn(turn, "aborted");
        } else if (reason?.kind === "max-tokens") {
          this.closeTurn(turn, "length");
        } else {
          this.closeTurn(turn, "stop");
        }
        return;
      }
      default:
        return;
    }
  }

  private noteClosing(text: string): void {
    if (this.turn.kind === "running") this.turn.closing = text;
  }

  private addUsage(usage: FmUsage): void {
    const turn = this.turn;
    if (turn.kind !== "running") return;
    const sum = (a: number | undefined, b: number | undefined) => (a ?? 0) + (b ?? 0);
    const held = turn.usage ?? {};
    turn.usage = {
      ...held,
      input: sum(held.input, usage.input),
      output: sum(held.output, usage.output),
      cacheRead: sum(held.cacheRead, usage.cacheRead),
      cacheWrite: sum(held.cacheWrite, usage.cacheWrite),
      reasoning: sum(held.reasoning, usage.reasoning),
    };
  }

  /**
   * One DSH turn closed: the record's end for it. The prompt's own
   * `turn_end` and `turn_closed` wait for the session to turn idle, since a
   * queued follow-up runs as another DSH turn of the same prompt.
   */
  private closeTurn(
    turn: Turn,
    stop: "stop" | "error" | "aborted" | "length",
    error?: string,
  ): void {
    if (turn.kind !== "running") return;
    this.record?.end(stop, this.model, error);
    this.callNames.clear();
  }

  /** DSH says the session is idle: the prompt's turn, and any queued follow-up, is done. */
  private settleIdle(): void {
    const turn = this.turn;
    if (turn.kind !== "running") return;
    this.turn = { kind: "idle" };
    const usage = turn.usage;
    this.emit({ type: "turn_end", taskId: this.spec.owner, ...(usage ? { usage } : {}) });
    this.emit({ type: "turn_closed", ...(turn.closing ? { text: turn.closing } : {}) });
    // The app's own record is on disk before the prompt answers, as Pi's is.
    const record = this.record;
    if (record) void record.flushed().then(() => turn.resolve());
    else turn.resolve();
  }

  private async run(
    turn: Running,
    text: string,
    images: SessionImage[] | undefined,
    order: string | undefined,
  ): Promise<void> {
    try {
      // A changed prompt or effort reattaches the next prompt to a fresh runtime.
      const live = await this.attach();
      if (turn !== this.turn) return;
      if (order) this.orders.set(sha256(text), order);
      await live.connection.request("session/query", {
        sessionId: this.id,
        contentBlocks: contentBlocks(text, images),
      });
      this.created = true;
    } catch (error) {
      if (turn !== this.turn) return;
      this.turn = { kind: "idle" };
      const message = error instanceof Error ? error.message : String(error);
      if (!turn.failed) this.emit({ type: "turn_failed", taskId: this.spec.owner, error: message });
      this.emit({ type: "turn_end", taskId: this.spec.owner });
      this.emit({ type: "turn_closed" });
      this.record?.end("error", this.model, message);
      turn.reject(new Error(message));
    }
  }

  private emit(event: SessionEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A listener's fault never breaks the session.
      }
    }
  }

  private note(line: string): void {
    this.deps.log?.(line);
  }

  private async cleanup(live: Live): Promise<void> {
    for (const off of live.offs) off();
    await live.toolServer.stop().catch(() => {});
    await this.removePatchDir(live.patchDir);
  }

  private async removePatchDir(dir: string): Promise<void> {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** A coding tool (Pi's definition through `dshCodingTools`) as a bound tool. */
function boundCodingTool(tool: DshCodingTool): BoundTool {
  return boundTool({
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters as TObject,
    run: async (params, signal) => {
      const callId = randomUUID();
      const output = await tool.execute(callId, params, signal);
      const text = output.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => part.text)
        .join("");
      const images = output.content
        .filter(
          (part): part is { type: "image"; data: string; mimeType: string } =>
            part.type === "image",
        )
        .map((part) => ({ data: part.data, mimeType: part.mimeType }));
      if (output.isError) throw new Error(text);
      return { text, ...(images.length ? { images } : {}) };
    },
  });
}

/** Map DSH's reasoning effort for an Infinitary thinking level. */
function dshEffortOf(level: string | undefined): DshEffort | undefined {
  if (
    level === "minimal" ||
    level === "low" ||
    level === "medium" ||
    level === "high" ||
    level === "xhigh" ||
    level === "max"
  ) {
    return level;
  }
  return undefined;
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

type DshUsage = NonNullable<NonNullable<DshEvent["data"]>["usage"]>;

function usageOf(usage: DshUsage | undefined): FmUsage | undefined {
  if (!usage) return undefined;
  const out: FmUsage = {};
  if (typeof usage.inputTokens === "number") out.input = usage.inputTokens;
  if (typeof usage.outputTokens === "number") out.output = usage.outputTokens;
  if (typeof usage.cacheReadTokens === "number") out.cacheRead = usage.cacheReadTokens;
  if (typeof usage.cacheWriteTokens === "number") out.cacheWrite = usage.cacheWriteTokens;
  if (typeof usage.reasoningTokens === "number") out.reasoning = usage.reasoningTokens;
  return Object.keys(out).length > 0 ? out : undefined;
}

// i18n-exempt: model-facing failure text, never shown to a person
const ENDED_TEXT = "This session has ended.";
// i18n-exempt: model-facing failure text, never shown to a person
const BUSY_TEXT = "This session is still working on its current turn.";
