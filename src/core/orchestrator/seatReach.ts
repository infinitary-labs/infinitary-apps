import { BEDROCK_PROVIDER_ID } from "@shared/providers";
import { claudeAddress } from "../claude/claudeAddress";
import { bedrockEndpoint, savedBedrockAddress } from "../pi/bedrock";
import type { ModelRuntime } from "../pi/types";
import type { StandIns } from "../standIns";
import { type ModelAddress, reachesModel } from "./providerReach";

/** The seat asked about: the model, and for one through Pi the runtime that serves it. */
export type SeatReachAsk = {
  model: { provider: string; id: string };
  backend: "pi" | "claude" | "antigravity";
  runtime?: ModelRuntime;
};

type SeatReachStandIns = Pick<StandIns, "claudeApiUrl" | "bedrockUrl">;

/**
 * Where a seat's requests go. Pi's leave from this process, so they take the
 * environment's proxy only where Node was told to (`NODE_USE_ENV_PROXY`), and
 * Bedrock's never do. Undefined when the app knows no address, such as a
 * connection that was removed.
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
  const url = runtime.getModel(model.provider, model.id)?.baseUrl;
  if (!url || !URL.canParse(url)) return undefined;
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
