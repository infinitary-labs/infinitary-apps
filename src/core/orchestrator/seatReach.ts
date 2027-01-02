import { isCustomApiProvider } from "@shared/customApi";
import { BEDROCK_PROVIDER_ID } from "@shared/providers";
import { claudeAddress } from "../claude/claudeAddress";
import { bedrockEndpoint, savedBedrockAddress } from "../pi/bedrock";
import { signInAddress } from "../pi/modelRuntime";
import type { ModelRuntime } from "../pi/types";
import type { StandIns } from "../standIns";
import type { FirstmateAgentOptions } from "./firstmateAgentOptions";
import type { LocalOrchestratorSeat } from "./localOrchestrator";
import { type ModelAddress, reachesModel } from "./providerReach";
import type { SeatBinding } from "./seat";

/** The seat asked about: the model, and for one through Pi the runtime that serves it. */
export type SeatReachAsk = {
  model: { provider: string; id: string };
  backend: "pi" | "claude" | "antigravity";
  runtime?: ModelRuntime;
};

export function seatAsk(model: SeatReachAsk["model"], binding: SeatBinding): SeatReachAsk {
  const { backend } = binding;
  return { model, backend, ...(backend === "pi" ? { runtime: binding.runtime } : {}) };
}

/** What a seat with nothing attached, as after a restart, opens on next: its saved choice. */
export async function seatOpensOn(
  {
    settings,
    flagship,
    modelRuntime,
  }: Pick<FirstmateAgentOptions, "settings" | "flagship" | "modelRuntime">,
  local: LocalOrchestratorSeat | undefined,
): Promise<SeatReachAsk | undefined> {
  if (local) return seatAsk(local.model, { backend: "pi", runtime: local.runtime, local: true });
  const model = settings.getFirstmateModel();
  const binding = flagship
    ? model && (await flagship.savedBinding(model.provider))
    : { backend: "pi" as const, runtime: modelRuntime };
  return model && binding ? seatAsk(model, binding) : undefined;
}

type SeatReachStandIns = Pick<StandIns, "claudeApiUrl" | "bedrockUrl">;

/**
 * Where a seat's requests go. Pi's leave from this process, so they take the
 * environment's proxy only where Node was told to (`NODE_USE_ENV_PROXY`), and
 * Bedrock's and a custom connection's never do. A custom model names no
 * address of its own, so its connection's is read. Undefined when the app
 * knows no address, such as a connection that was removed.
 */
export async function seatAddress(
  { model, backend, runtime }: SeatReachAsk,
  standIns: SeatReachStandIns = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModelAddress | undefined> {
  if (backend === "claude")
    return standIns.claudeApiUrl ? { url: standIns.claudeApiUrl } : claudeAddress();
  if (backend !== "pi" || !runtime) return undefined;
  if (model.provider === BEDROCK_PROVIDER_ID) {
    const saved = (await runtime.getAuth(BEDROCK_PROVIDER_ID))?.env;
    const url =
      savedBedrockAddress(saved)?.address?.baseUrl ??
      (saved?.AWS_REGION ? bedrockEndpoint(saved.AWS_REGION, standIns.bedrockUrl) : undefined);
    return url === undefined ? undefined : { url };
  }
  const served = runtime.getModel(model.provider, model.id);
  if (!served) return undefined;
  if (isCustomApiProvider(model.provider)) {
    const url = runtime.getProvider(model.provider)?.baseUrl;
    return url === undefined ? undefined : { url };
  }
  const url = (await signInAddress(runtime, model.provider)) ?? served.baseUrl;
  if (!URL.canParse(url)) return undefined;
  return { url, ...(env.NODE_USE_ENV_PROXY === "1" ? { proxyEnv: env } : {}) };
}

/** Whether the seat's model can be reached now; undefined when that cannot be asked. */
export async function seatReaches(
  ask: SeatReachAsk,
  standIns?: SeatReachStandIns,
): Promise<boolean | undefined> {
  try {
    const address = await seatAddress(ask, standIns);
    return address && (await reachesModel(address));
  } catch {
    return undefined;
  }
}
