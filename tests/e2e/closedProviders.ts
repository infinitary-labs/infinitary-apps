/**
 * Where a journey's made-up provider sign-ins go: a port nothing listens on
 * (9, discard) on this computer, never Codex, Grok, Claude, Kimi, Copilot,
 * OpenRouter or OpenCode Go with a made-up token, whose answer would make a
 * journey depend on the network (docs/e2e-contracts.md). A spec that serves
 * a turn points the provider at its stand-in in `modelsJson`, and one that
 * serves an allowance read names its own stub in `env`.
 */
export const CLOSED_ORIGIN = "http://127.0.0.1:9";

/**
 * The settings an unpackaged app reads for it (`hermeticEnv`), and a work
 * computer's helper a spec runs in its own process, which takes the
 * runner's own environment (`globalSetup.ts`).
 */
export const CLOSED_PROVIDERS_ENV = {
  // Every Pi provider's turns, a sign-in's own address and Grok's pictures,
  // each at its own path (`src/core/pi/providerAddress.ts`); the first mate
  // runs on a seeded Grok subscription by default, even beside the mock.
  INFINITARY_PROVIDER_ORIGIN: CLOSED_ORIGIN,
  // A seeded Grok API key's allowance read.
  INFINITARY_GROK_KEY_URL: `${CLOSED_ORIGIN}/v1/api-key`,
  // A seeded Codex, Grok subscription and Kimi Code sign-in's reads.
  INFINITARY_CODEX_USAGE_URL: `${CLOSED_ORIGIN}/backend-api/wham/usage`,
  INFINITARY_GROK_USAGE_URL: `${CLOSED_ORIGIN}/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig`,
  INFINITARY_KIMI_USAGE_URL: `${CLOSED_ORIGIN}/coding/v1/usages`,
  // A seeded Claude login's read, whose answer from Anthropic (a 429 or a
  // 401) would make the row depend on the network.
  INFINITARY_CLAUDE_USAGE_URL: `${CLOSED_ORIGIN}/api/oauth/usage`,
  // A seeded Copilot sign-in's read, never GitHub's changed answer (INF-14077).
  INFINITARY_COPILOT_USAGE_URL: `${CLOSED_ORIGIN}/copilot_internal/user`,
  // An OpenCode Go key's read.
  INFINITARY_OPENCODE_GO_USAGE_URL: `${CLOSED_ORIGIN}/inference/go/v1/usage`,
  // A seeded Codex or Grok sign-in's own model list, which a helper reads
  // with its allowance; an unpackaged app reads none offline (`PI_OFFLINE`).
  INFINITARY_CODEX_MODELS_URL: `${CLOSED_ORIGIN}/backend-api/codex/models`,
  INFINITARY_GROK_MODELS_URL: `${CLOSED_ORIGIN}/v1/models`,
};

/**
 * The variables Pi reads as a provider's own sign-in when the account's store
 * holds none: every built-in provider's key, and the settings Google Vertex
 * and Cloudflare sign in with. A runner's shell may carry one. The app
 * ignores such a key (`storedKeyOnly`, `docs/architecture.md`), and the
 * launcher drops it anyway so no journey depends on that guard holding.
 * Amazon's and Anthropic's go with `withoutAwsEnvironment` and
 * `withoutRunnerSession`.
 * `tests/e2e-launch.test.ts` fails for a variable a provider reads that a
 * hermetic launch keeps.
 */
export const PROVIDER_KEY_VARIABLES: ReadonlySet<string> = new Set([
  "AI_GATEWAY_API_KEY",
  "ANT_LING_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "BASETEN_API_KEY",
  "CEREBRAS_API_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_GATEWAY_ID",
  "COPILOT_GITHUB_TOKEN",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "GCLOUD_PROJECT",
  "GEMINI_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_API_KEY",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_PROJECT",
  "GROQ_API_KEY",
  "HF_TOKEN",
  "KIMI_API_KEY",
  "META_API_KEY",
  "MINIMAX_API_KEY",
  "MINIMAX_CN_API_KEY",
  "MISTRAL_API_KEY",
  "MOONSHOT_API_KEY",
  "NVIDIA_API_KEY",
  "OPENAI_API_KEY",
  "OPENCODE_API_KEY",
  "OPENROUTER_API_KEY",
  "QWEN_TOKEN_PLAN_API_KEY",
  "QWEN_TOKEN_PLAN_CN_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
  "RADIUS_API_KEY",
  "TOGETHER_API_KEY",
  "TYPESAFE_API_KEY",
  "XAI_API_KEY",
  "XIAOMI_API_KEY",
  "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  "ZAI_API_KEY",
  "ZAI_CODING_CN_API_KEY",
]);

export function withoutProviderKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !PROVIDER_KEY_VARIABLES.has(name)),
  );
}

/**
 * Every address of a model provider a packaged launch asks on a seeded
 * sign-in: its turns, a sign-in's own address, Grok's pictures, every
 * allowance read and a sign-in's own model list. A packaged launch reads
 * none of the settings above, so its own entry (`packagedEntry`) moves each
 * to the closed port in its process (`closeProviderAddresses`).
 * `tests/e2e-provider-addresses.bounded.test.ts` and `tests/e2e-launch.test.ts`
 * fail for an address a provider asks that this list leaves out.
 */
export const PROVIDER_ADDRESSES = [
  "https://chatgpt.com/",
  "https://api.x.ai/",
  "https://grok.com/",
  "https://api.anthropic.com/api/oauth/usage",
  "https://api.kimi.com/",
  "https://api.individual.githubcopilot.com/",
  "https://api.github.com/copilot_internal/",
  "https://openrouter.ai/",
  "https://opencode.ai/",
];

/**
 * What a packaged launch's entry runs before the app loads: every request
 * to a provider's address moves to the closed port.
 */
export function closedProvidersScript(): string {
  return `(${closeProviderAddresses.toString()})(${JSON.stringify(PROVIDER_ADDRESSES)}, ${JSON.stringify(CLOSED_ORIGIN)});`;
}

/**
 * Moves every request this process makes to one of `addresses` to
 * `origin`, its path kept, over `fetch` and `WebSocket`, which Pi, the
 * allowance reads and Grok's pictures all ask through. It runs as text
 * (`closedProvidersScript`), so it names nothing outside itself.
 */
export function closeProviderAddresses(addresses: readonly string[], origin: string): void {
  const moved = (url: string, socket: boolean): string => {
    // A socket's address is matched and moved as the web address it upgrades.
    const asked = socket ? url.replace(/^ws(s?):/u, "http$1:") : url;
    if (!addresses.some((address) => asked.startsWith(address))) return url;
    const there = `${origin}${asked.slice(new URL(asked).origin.length)}`;
    return socket ? there.replace(/^http/u, "ws") : there;
  };
  const fetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    if (!(input instanceof Request)) return fetch(moved(String(input), false), init);
    const url = moved(input.url, false);
    return fetch(url === input.url ? input : new Request(url, input), init);
  }) as typeof globalThis.fetch;
  const Socket = globalThis.WebSocket;
  if (typeof Socket !== "function") return;
  globalThis.WebSocket = class extends Socket {
    constructor(url: string | URL, options?: ConstructorParameters<typeof WebSocket>[1]) {
      super(moved(String(url), true), options);
    }
  };
}
