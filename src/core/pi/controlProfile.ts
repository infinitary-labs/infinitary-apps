import { MISTRAL_VIBE_PROVIDER_ID } from "@shared/providers";
import type { ControlProfile, SessionBackend } from "../session/session";

/**
 * Pi's in-process SDK delivers the whole contract natively. One constant so
 * the factory's declaration and each session's own cannot drift apart.
 */
export const PI_CONTROL_PROFILE: ControlProfile = {
  steer: "native",
  interruptGranularity: "turn",
  quotaEvents: false,
  // The crewmate's bash is the host's own tool (it shadows Pi's blocking
  // builtin), so every background job is in the job registry: an idle Pi
  // crewmate with an empty registry and an empty lane is provably stopped.
  backgroundWork: "host",
  // Pi reports a failed turn as prose; `isAuthFailureMessage` reads it.
  failureSignals: "text",
};

/**
 * Mistral Vibe's profile: Pi's own session machinery, except that Vibe cannot
 * accept a native mid-turn steer. Steers queue as follow-up turns and the
 * Firstmate seat, which needs native steer, refuses the provider.
 */
export const MISTRAL_VIBE_CONTROL_PROFILE: ControlProfile = {
  ...PI_CONTROL_PROFILE,
  steer: "followup-queue",
};

/** A backend's static control profile, or a lookup by model provider when it differs (Mistral Vibe on Pi). */
export type ControlProfileSource =
  | ControlProfile
  | ((modelProvider: string | undefined) => ControlProfile);

/** The control profiles a computer runs each backend with, from the home's factories. */
export type ControlProfiles = {
  pi: ControlProfileSource;
  claude?: ControlProfileSource;
  antigravity?: ControlProfileSource;
};

/** The control profile of a session routed to this provider id. */
export function controlProfileForModelProvider(providerId: string | undefined): ControlProfile {
  return providerId === MISTRAL_VIBE_PROVIDER_ID
    ? MISTRAL_VIBE_CONTROL_PROFILE
    : PI_CONTROL_PROFILE;
}

/** The control profile for a conversation on `backend` serving `providerId` (Mistral Vibe on Pi is followup-queue). */
export function controlProfileForPlaced(
  profiles: ControlProfiles,
  backend: SessionBackend,
  providerId: string | undefined,
): ControlProfile | undefined {
  const source = profiles[backend];
  if (!source) return undefined;
  const configured = typeof source === "function" ? source(providerId) : source;
  return backend === "pi" && providerId === MISTRAL_VIBE_PROVIDER_ID
    ? MISTRAL_VIBE_CONTROL_PROFILE
    : configured;
}
