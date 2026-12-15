import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  type DaybreakFailureCode,
  type DaybreakRequestFailure,
  type DaybreakSelection,
  daybreakRequestFailureSchema,
  daybreakSelectionSchema,
} from "@shared/daybreak";
import { daybreakFailureText } from "@shared/daybreakWords";
import { DaybreakFailure, DaybreakRequest, type DaybreakSnapshot } from "./daybreakRequest";
import type { ModelRuntime } from "./types";

export type DaybreakPolicy = {
  prepare?: (
    model: Parameters<ModelRuntime["streamSimple"]>[0],
  ) => Promise<SimpleStreamOptions | undefined>;
  read: () => DaybreakSnapshot;
  supports: (model: Parameters<ModelRuntime["streamSimple"]>[0]) => boolean;
  record: (selection: DaybreakSelection, snapshot: DaybreakSnapshot) => void;
};

const policies = new WeakMap<ModelRuntime, DaybreakPolicy>();
const SELECTION_DIAGNOSTIC = "infinitary_daybreak_selection";
const snapshotKey = Symbol("daybreak-request-snapshot");
type RequestOptions = SimpleStreamOptions & { [snapshotKey]?: DaybreakSnapshot };

/** Speed fallback keeps the original choice but each adapter attempt gets a new confirmation. */
export function daybreakOptions(
  runtime: ModelRuntime,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions | undefined {
  const policy = policies.get(runtime);
  return policy ? ({ ...options, [snapshotKey]: { ...policy.read() } } as RequestOptions) : options;
}

/** A request facade must still snapshot its account before asynchronous speed selection. */
export function carryDaybreakPolicy(source: ModelRuntime, facade: ModelRuntime): ModelRuntime {
  const policy = policies.get(source);
  if (policy) policies.set(facade, policy);
  return facade;
}

export function daybreakSelectionOf(message: unknown): DaybreakSelection | undefined {
  if (
    !message ||
    typeof message !== "object" ||
    !("diagnostics" in message) ||
    !Array.isArray(message.diagnostics)
  )
    return undefined;
  const diagnostic = message.diagnostics.findLast(
    (entry) => entry && typeof entry === "object" && entry.type === SELECTION_DIAGNOSTIC,
  );
  const selection = daybreakSelectionSchema.safeParse(diagnostic?.details);
  return selection.success ? selection.data : undefined;
}

export function daybreakFailureOf(message: unknown): DaybreakRequestFailure | undefined {
  const failure = daybreakRequestFailureSchema.safeParse(daybreakSelectionOf(message));
  return failure.success ? failure.data : undefined;
}

function rememberSelection(message: AssistantMessage, selection: DaybreakSelection): void {
  // Pi persists diagnostics and the request observer copies them, unlike object-identity metadata.
  message.diagnostics = [
    ...(message.diagnostics?.filter((entry) => entry.type !== SELECTION_DIAGNOSTIC) ?? []),
    { type: SELECTION_DIAGNOSTIC, timestamp: Date.now(), details: selection },
  ];
}

/** Account-local facade; it never changes the shared model definition or Pi's provider registry. */
export function daybreakRuntime(runtime: ModelRuntime, policy: DaybreakPolicy): ModelRuntime {
  const stream: ModelRuntime["streamSimple"] = (model, context, options) => {
    const current = policy.read();
    const snapshot = { ...((options as RequestOptions | undefined)?.[snapshotKey] ?? current) };
    if (!snapshot.enabled) return runtime.streamSimple(model, context, options);
    const request = new DaybreakRequest(snapshot, model, (selection) =>
      policy.record(selection, snapshot),
    );
    const output = createAssistantMessageEventStream();
    let last: AssistantMessage | undefined;
    let refusal = false;
    const failed = (code: DaybreakFailureCode, message?: AssistantMessage): AssistantMessage => {
      request.fail(code);
      const kept: AssistantMessage = {
        ...(message ?? last ?? emptyMessage(model)),
        stopReason: "error",
        // Provider prose must not trigger Pi's string-based automatic retry or an account reroute.
        errorMessage: daybreakFailureText(request.read().failure ?? code),
      };
      rememberSelection(kept, request.read());
      return kept;
    };
    void (async () => {
      try {
        if (snapshot.accountId !== current.accountId) throw new DaybreakFailure("changed-login");
        if (!policy.supports(model)) throw new DaybreakFailure("unsupported-route");
        const prepared = await policy.prepare?.(model);
        const source = runtime.streamSimple(model, context, {
          ...options,
          ...prepared,
          maxRetries: 0,
          onPayload: async (payload, served) => {
            const changed = await options?.onPayload?.(payload, served);
            return request.payload(
              changed ?? payload,
              policy.supports(served),
              policy.read().generation,
            );
          },
          onProviderStreamEvent: async (data, served) => {
            request.event(data);
            refusal ||= programRefusal(data);
            await options?.onProviderStreamEvent?.(data, served);
          },
        });
        for await (const event of source) {
          if ("partial" in event) last = event.partial;
          if (event.type === "done") {
            last = event.message;
            try {
              request.finish();
              rememberSelection(event.message, request.read());
              output.push(event);
              output.end(event.message);
            } catch (error) {
              const message = failed(
                error instanceof DaybreakFailure ? error.code : "unconfirmed",
                event.message,
              );
              output.push({ type: "error", reason: "error", error: message });
              output.end(message);
            }
            return;
          }
          if (event.type === "error") {
            const message = failed(refusal ? "refused" : "interrupted", event.error);
            if (event.reason === "aborted") message.stopReason = "aborted";
            output.push({ type: "error", reason: event.reason, error: message });
            output.end(message);
            return;
          }
          output.push(event);
        }
        const message = failed("interrupted", await source.result());
        output.push({ type: "error", reason: "error", error: message });
        output.end(message);
      } catch (error) {
        const message = failed(error instanceof DaybreakFailure ? error.code : "interrupted");
        output.push({ type: "error", reason: "error", error: message });
        output.end(message);
      }
    })();
    return output;
  };
  const wrapped = new Proxy(runtime, {
    get(target, property) {
      if (property === "streamSimple") return stream;
      if (property === "completeSimple")
        return (...args: Parameters<typeof stream>) => stream(...args).result();
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  policies.set(wrapped, policy);
  return wrapped;
}

function programRefusal(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const event = value as Record<string, unknown>;
  if (event.type !== "error" && event.type !== "response.failed") return false;
  const response =
    event.response && typeof event.response === "object"
      ? (event.response as Record<string, unknown>)
      : undefined;
  const error = response?.error ?? event.error ?? event;
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      [
        "invalid_access_program",
        "unsupported_access_program",
        "access_program_not_enabled",
      ].includes(String(error.code)),
  );
}

function emptyMessage(model: Parameters<ModelRuntime["streamSimple"]>[0]): AssistantMessage {
  return {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    content: [],
    stopReason: "error",
    timestamp: Date.now(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}
