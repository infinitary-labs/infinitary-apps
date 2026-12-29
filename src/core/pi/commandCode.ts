import type { Api, Model, Provider, ProviderHeaders } from "@earendil-works/pi-ai";
import {
  anthropicMessagesApi,
  createProvider,
  envApiKeyAuth,
  openAICompletionsApi,
  openAIResponsesApi,
} from "@earendil-works/pi-ai/compat";
import { COMMAND_CODE_PROVIDER_ID } from "@shared/providers";
import { COMMAND_CODE_MODELS } from "./commandCodeModels";
import { storedKeyOnly } from "./storedKeyOnly";

export const COMMAND_CODE_SESSION_HEADER = "CommandCode-Session-Id";

function hasHeader(headers: ProviderHeaders | undefined, name: string): boolean {
  const expected = name.toLowerCase();
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === expected);
}

/**
 * The Provider API refuses a generation request that carries no stable
 * session ID per conversation (400 `session_id_required`). A person's own
 * CommandCode-Session-Id header travels untouched and no duplicate is added.
 */
function withSessionHeader<TOptions extends { sessionId?: string; headers?: ProviderHeaders }>(
  options: TOptions | undefined,
): TOptions | undefined {
  if (!options?.sessionId || hasHeader(options.headers, COMMAND_CODE_SESSION_HEADER)) {
    return options;
  }
  return {
    ...options,
    headers: { ...options.headers, [COMMAND_CODE_SESSION_HEADER]: options.sessionId },
  };
}

type Streams = {
  stream: (
    model: Model<Api>,
    context: Parameters<ReturnType<typeof openAICompletionsApi>["stream"]>[1],
    options?: Parameters<ReturnType<typeof openAICompletionsApi>["stream"]>[2],
  ) => ReturnType<ReturnType<typeof openAICompletionsApi>["stream"]>;
  streamSimple: (
    model: Model<Api>,
    context: Parameters<ReturnType<typeof openAICompletionsApi>["streamSimple"]>[1],
    options?: Parameters<ReturnType<typeof openAICompletionsApi>["streamSimple"]>[2],
  ) => ReturnType<ReturnType<typeof openAICompletionsApi>["streamSimple"]>;
};

function withCommandCodeSessionHeader(streams: Streams): Streams {
  return {
    ...streams,
    stream: (model, context, options) => streams.stream(model, context, withSessionHeader(options)),
    streamSimple: (model, context, options) =>
      streams.streamSimple(model, context, withSessionHeader(options)),
  };
}

/**
 * Infinitary's Command Code subscription provider. Pi 1.10.0 bundles no
 * Command Code provider, so the app registers this one under the provider id.
 * Sign-in pastes only a Studio key (`envApiKeyAuth`'s secret prompt); auth is
 * wrapped with `storedKeyOnly`, so a CMD_API_KEY or COMMAND_CODE_API_KEY in
 * the computer's environment never signs in or serves a model.
 */
export function commandCodeProvider(): Provider {
  return storedKeyOnly(
    createProvider<Api>({
      id: COMMAND_CODE_PROVIDER_ID,
      name: "Command Code", // i18n-exempt: a product's own name
      baseUrl: COMMAND_CODE_MODELS[0]?.baseUrl,
      auth: {
        apiKey: envApiKeyAuth("Command Code Studio key", []), // i18n-exempt: Pi's credential prompt label, never shown in the window
      },
      models: [...COMMAND_CODE_MODELS],
      api: {
        "anthropic-messages": withCommandCodeSessionHeader(anthropicMessagesApi()),
        "openai-completions": withCommandCodeSessionHeader(openAICompletionsApi()),
        "openai-responses": withCommandCodeSessionHeader(openAIResponsesApi()),
      },
    }),
  );
}
