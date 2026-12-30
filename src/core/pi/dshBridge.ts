/**
 * DeepSeek Harness (DSH) model provider for Infinitary's Pi runtime.
 *
 * A model request on the `dsh` provider is served by a `dsh --profile sdk`
 * runtime over its stdio JSON-RPC protocol (`dsh-sdk-protocol`):
 * `initialize`, `session/query`, and `session.event` notifications whose
 * payload is a real DSH SessionEvent (`{sessionId, event: {type, seq, time,
 * data}}`). This bridge sends the Pi transcript as one user prompt and maps
 * the DSH turn back to Pi's `AssistantMessageEventStream`.
 *
 * The provider's model list is a seam (`DshCatalogSource`): a DSH-hosted
 * process or test stand-in supplies `{provider, id}` refs, and Infinitary's
 * own catalog code turns them into Pi models. With no source, the DSH
 * provider serves no models.
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  createAssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { hostEnv } from "../hostEnv";

/** The provider id this bridge registers in a Pi ModelRuntime. */
export const DSH_PROVIDER_ID = "dsh";

/** One DSH route (DSH provider id + model id) the catalog offers. */
export type DshRoute = { provider: string; id: string };

/** A source of DSH routes: the catalog the DSH runtime serves. */
export type DshCatalogSource = () => readonly unknown[];

/** What the SDK `initialize` reply tells us about the runtime it serves. */
export type DshInitializeResult = {
  serverInfo?: { name?: string; version?: string };
};

type JsonRpcRequest = { jsonrpc: "2.0"; id: number; method: string; params?: unknown };
type JsonRpcNotification = { jsonrpc: "2.0"; method: string; params?: unknown };
type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string };
};

/** How a server-initiated request is answered: a result, or a JSON-RPC error. */
export type DshRequestReply = { result: unknown } | { error: { code: number; message: string } };

/** One line-delimited JSON-RPC connection to a running DSH SDK runtime. */
export class DshSdkConnection {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly notifications = new Set<(method: string, params: unknown) => void>();
  private readonly requestHandlers = new Set<
    (method: string, params: unknown) => Promise<DshRequestReply> | DshRequestReply
  >();
  private readonly stderrListeners = new Set<(line: string) => void>();
  private buffer = "";
  private stderrBuffer = "";
  private closed = false;
  private exited = false;
  private readonly child: ChildProcessWithoutNullStreams;
  /** Resolves when the runtime process has exited (for any reason). */
  readonly exitedPromise: Promise<void>;

  constructor(command: string, args: string[], env: NodeJS.ProcessEnv) {
    this.child = spawn(command, args, {
      env: hostEnv(env),
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      // DSH diagnostics belong on stderr; keep the protocol channel clean.
      this.stderrBuffer += chunk;
      let newline = this.stderrBuffer.indexOf("\n");
      while (newline !== -1) {
        const line = this.stderrBuffer.slice(0, newline);
        this.stderrBuffer = this.stderrBuffer.slice(newline + 1);
        for (const listener of this.stderrListeners) listener(line);
        newline = this.stderrBuffer.indexOf("\n");
      }
    });
    this.exitedPromise = new Promise<void>((resolve) => {
      const done = () => {
        this.exited = true;
        this.failPending(new Error("DSH SDK runtime exited"));
        resolve();
      };
      this.child.once("exit", done);
      this.child.once("error", (error) => {
        this.failPending(error);
        done();
      });
    });
  }

  onNotification(listener: (method: string, params: unknown) => void): () => void {
    this.notifications.add(listener);
    return () => this.notifications.delete(listener);
  }

  /**
   * Handles a server-initiated JSON-RPC request (one that carries both an id
   * and a method: `approval/request`, `user-question/ask`). The first
   * registered handler answers; an unanswered request gets `-32601`, as the
   * DSH SDK protocol specifies.
   */
  onRequest(
    handler: (method: string, params: unknown) => Promise<DshRequestReply> | DshRequestReply,
  ): () => void {
    this.requestHandlers.add(handler);
    return () => this.requestHandlers.delete(handler);
  }

  onStderr(listener: (line: string) => void): () => void {
    this.stderrListeners.add(listener);
    return () => this.stderrListeners.delete(listener);
  }

  get running(): boolean {
    return !this.exited;
  }

  request<T>(method: string, params?: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error("DSH SDK connection is closed"));
    const id = this.nextId++;
    const message: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params === undefined ? {} : { params }),
    };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.write(message);
    });
  }

  /** Ends the connection's stdin; the runtime exits when it sees EOF. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failPending(new Error("DSH SDK connection closed"));
    try {
      this.child.stdin.end();
    } catch {
      // already gone
    }
  }

  /** Ends the connection and, when the runtime does not exit, kills the process. */
  async kill(graceMs = 2000): Promise<void> {
    this.close();
    if (this.exited) return;
    try {
      this.child.kill("SIGTERM");
    } catch {
      return;
    }
    const exited = await Promise.race([
      this.exitedPromise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), graceMs)),
    ]);
    if (!exited && !this.exited) {
      try {
        this.child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  }

  private write(message: JsonRpcRequest | JsonRpcNotification | JsonRpcResponse): void {
    try {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.failPending(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) this.onLine(line);
      newline = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let frame: {
      id?: number;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code?: number; message?: string };
    };
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    // A response to our own request: an id, no method.
    if (typeof frame.id === "number" && frame.method === undefined) {
      const waiter = this.pending.get(frame.id);
      if (!waiter) return;
      this.pending.delete(frame.id);
      if (frame.error) waiter.reject(new Error(frame.error.message ?? "DSH SDK request failed"));
      else waiter.resolve(frame.result);
      return;
    }
    if (typeof frame.method === "string") {
      // A server-initiated request: both an id and a method.
      if (typeof frame.id === "number") {
        void this.answerRequest(frame.id, frame.method, frame.params);
        return;
      }
      for (const listener of this.notifications) listener(frame.method, frame.params);
    }
  }

  private async answerRequest(id: number, method: string, params: unknown): Promise<void> {
    const handler = [...this.requestHandlers][0];
    if (!handler) {
      this.write({
        jsonrpc: "2.0",
        id,
        // i18n-exempt: a JSON-RPC protocol error, never shown to a person
        error: { code: -32601, message: `No handler for ${method}` },
      });
      return;
    }
    try {
      const reply = await handler(method, params);
      if ("result" in reply) this.write({ jsonrpc: "2.0", id, result: reply.result });
      else this.write({ jsonrpc: "2.0", id, error: reply.error });
    } catch (error) {
      this.write({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  private failPending(error: Error): void {
    this.closed = true;
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }
}

/** Where the DSH SDK runtime lives, read from the environment with a default. */
export async function dshSdkCommand(
  env: Record<string, string | undefined> = process.env,
): Promise<{
  command: string;
  args: string[];
}> {
  const explicit = env.DSH_BIN ?? env.DSH_COMMAND;
  // `DSH_PROFILE` is the person's DSH app profile (`web`), never the SDK
  // runtime's: the SDK runtime has its own profile (`sdk`), and a web
  // profile has no `sdk-jsonrpc-server` entry at all.
  const profileArgs = ["--profile", env.DSH_SDK_PROFILE ?? "sdk"];
  const patch = env.DSH_PATCH;
  const patchArgs = patch ? ["--patch", patch] : [];
  if (explicit) return { command: explicit, args: [...profileArgs, ...patchArgs] };
  const installDir = env.DSH_INSTALL_DIR;
  const runtimeBin = join(homedir(), ".local/share/deepseek-harness/runtime/bin/dsh");
  let hasRuntimeBin = false;
  try {
    await access(runtimeBin);
    hasRuntimeBin = true;
  } catch {
    // no runtime install here; fall through to the install dir or PATH
  }
  const command = hasRuntimeBin ? runtimeBin : installDir ? join(installDir, "lib/bin.js") : "dsh";
  return { command, args: [...profileArgs, ...patchArgs] };
}

/** The DSH provider id a Pi model should route through; `undefined` for non-DSH models. */
export function dshRouteFor(model: { provider?: string }): string | undefined {
  return model.provider === DSH_PROVIDER_ID ? DSH_PROVIDER_ID : undefined;
}

/** Map Pi's thinking levels onto DSH's reasoning-effort identifiers. */
function dshReasoningEffort(level: string | undefined): string | undefined {
  if (!level || level === "off") return undefined;
  return level;
}

/** The DSH route a Pi model on the `dsh` provider targets: `dsh` id is `<provider>/<model>`. */
export function dshRouteOf(model: { id: string; provider: string }): DshRoute | undefined {
  if (model.provider !== DSH_PROVIDER_ID) return undefined;
  const slash = model.id.indexOf("/");
  if (slash <= 0) return undefined;
  return { provider: model.id.slice(0, slash), id: model.id.slice(slash + 1) };
}

/** Map a Pi request context onto the DSH `session/query` content blocks. */
function toDshContentBlocks(context: Context): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  const system = context.systemPrompt?.trim();
  if (system) blocks.push({ type: "text", text: `<system>\n${system}\n</system>` });
  for (const message of context.messages) {
    if (message.role === "user") {
      if (typeof message.content === "string") {
        blocks.push({ type: "text", text: message.content });
      } else {
        for (const part of message.content) {
          if (part.type === "text") blocks.push({ type: "text", text: part.text });
          else if (part.type === "image")
            blocks.push({ type: "image", data: part.data, mimeType: part.mimeType });
        }
      }
    } else if (message.role === "assistant") {
      const parts: string[] = [];
      for (const part of message.content) {
        if (part.type === "text") parts.push(part.text);
        else if (part.type === "thinking") parts.push(part.thinking);
        else if (part.type === "toolCall")
          // i18n-exempt: model-facing text, never shown to a person
          parts.push(`[tool call ${part.name} ${JSON.stringify(part.arguments)}]`);
      }
      if (parts.length > 0)
        blocks.push({ type: "text", text: `<assistant>\n${parts.join("\n")}\n</assistant>` });
    } else if (message.role === "toolResult") {
      const text = message.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      blocks.push({ type: "text", text: `<tool result>\n${text}\n</tool result>` });
    }
  }
  return blocks;
}

/** One DSH session event's data, loosely typed: only the fields we read. */
type DshEvent = {
  type?: string;
  data?: {
    message?: { role?: string; content?: unknown };
    usage?: {
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    };
    reason?: {
      kind?: string;
      error?: { message?: string };
    };
  };
};

/** Extract the DSH event out of a `session.event` notification's params. */
function readDshEvent(params: unknown): DshEvent | undefined {
  const value = params as { event?: DshEvent } | undefined;
  return value?.event;
}

/** Text blocks of a DSH assistant message. */
function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content as Array<{ type?: string; text?: string }>) {
    if (block?.type === "text" && typeof block.text === "string") text += block.text;
  }
  return text;
}

/**
 * Stream one DSH request as a Pi `AssistantMessageEventStream`.
 *
 * DSH owns the model call; the Pi transcript rides as one prompt, and the
 * DSH turn's assistant message, usage and end reason come back through
 * `session.event` / `session.status` notifications.
 */
export async function streamThroughDsh(
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions | undefined,
): Promise<AssistantMessageEventStream> {
  const stream = createAssistantMessageEventStream();
  const override = options as unknown as
    | { command?: string; args?: string[]; sessionId?: string }
    | undefined;
  const command = override?.command
    ? { command: override.command, args: override.args ?? [] }
    : await dshSdkCommand();
  const connection = new DshSdkConnection(command.command, command.args, {
    ...(options?.env ?? {}),
  });
  const timestamp = Date.now();
  const partial: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "pending",
    timestamp,
  };
  stream.push({ type: "start", partial });

  const sessionId =
    override?.sessionId ??
    `infinitary-${timestamp.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const route = dshRouteOf(model);
  let finished = false;
  const finish = (
    reason: "stop" | "length" | "toolUse" | "error" | "aborted",
    errorMessage?: string,
  ) => {
    if (finished) return;
    finished = true;
    partial.stopReason = reason;
    if (errorMessage) partial.errorMessage = errorMessage;
    if (reason === "error" || reason === "aborted") {
      stream.push({
        type: "error",
        reason: reason === "error" ? "error" : "aborted",
        error: partial,
      });
    } else {
      stream.push({ type: "done", reason, message: partial });
    }
  };
  const abort = () => {
    // i18n-exempt: model-facing failure text, never shown to a person
    finish("aborted", "Request aborted");
    connection.close();
  };
  options?.signal?.addEventListener("abort", abort, { once: true });

  try {
    if (!route) throw new Error(`No DSH route for model ${model.provider}/${model.id}`);
    await connection.request<DshInitializeResult>("initialize", {
      cwd: process.cwd(),
      provider: route.provider,
      model: route.id,
      ...(dshReasoningEffort(options?.reasoning)
        ? { reasoningEffort: dshReasoningEffort(options?.reasoning) }
        : {}),
      ...(options?.maxTokens ? { maxTokens: options.maxTokens } : {}),
    });

    connection.onNotification((method, params) => {
      const value = params as { sessionId?: string } | undefined;
      if (value?.sessionId !== undefined && value.sessionId !== sessionId) return;
      if (method === "session.status") {
        const status = (params as { status?: string } | undefined)?.status;
        if (status === "idle") {
          finish("stop");
          connection.close();
        }
        return;
      }
      if (method !== "session.event") return;
      const event = readDshEvent(params);
      if (!event) return;
      if (event.type === "assistant/message") {
        const text = assistantText(event.data?.message?.content);
        if (text) {
          partial.content.push({ type: "text", text });
          stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial });
        }
        const usage = event.data?.usage;
        if (usage) {
          const input = Number(usage.inputTokens ?? 0);
          const output = Number(usage.outputTokens ?? 0);
          partial.usage = {
            input,
            output,
            cacheRead: Number(usage.cacheReadTokens ?? 0),
            cacheWrite: Number(usage.cacheWriteTokens ?? 0),
            totalTokens: Number(usage.totalTokens ?? input + output),
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          };
        }
        return;
      }
      if (event.type === "turn/end") {
        const reason = event.data?.reason;
        if (reason?.kind === "completed") finish("stop");
        else if (reason?.kind === "max-tokens") finish("length");
        else if (reason?.kind === "aborted") {
          // i18n-exempt: model-facing failure text, never shown to a person
          finish("aborted", "Turn aborted");
        } else {
          // i18n-exempt: model-facing failure text, never shown to a person
          finish("error", reason?.error?.message ?? `DSH turn ended: ${reason?.kind ?? "unknown"}`);
        }
        connection.close();
      }
    });

    await connection.request("session/query", {
      sessionId,
      contentBlocks: toDshContentBlocks(context),
    });
  } catch (error) {
    finish("error", error instanceof Error ? error.message : String(error));
    connection.close();
  }
  return stream;
}

/** The provider config this bridge registers in a Pi `ModelRuntime`. */
export function dshProviderConfig(catalog?: DshCatalogSource) {
  return {
    // i18n-exempt: provider id label for the model runtime, never shown to a person
    name: "DeepSeek Harness",
    api: "openai-completions" as const,
    baseUrl: "dsh://sdk",
    apiKey: "dsh-sdk",
    streamSimple: (model: Model<Api>, context: Context, options?: SimpleStreamOptions) =>
      streamThroughDsh(model, context, options),
    models: catalog ? (catalog() as never) : [],
  };
}
