import { z } from "zod";
import { isCustomApiProvider } from "./customApi";

export const DAYBREAK_BLUE = "daybreak_blue" as const;

export const daybreakFailureSchema = z.enum([
  "unsupported-route",
  "payload",
  "changed-login",
  "unconfirmed",
  "refused",
  "interrupted",
]);
export type DaybreakFailureCode = z.infer<typeof daybreakFailureSchema>;

/** A request's facts, not an account's entitlement or another request's confirmation. */
export const daybreakSelectionSchema = z.object({
  requestId: z.string(),
  accountId: z.string(),
  model: z.object({ provider: z.string(), id: z.string() }),
  requested: z.boolean(),
  sent: z.boolean(),
  reported: z.string().max(128).optional(),
  phase: z.enum(["requested", "sent", "confirmed", "unconfirmed", "failed"]),
  failure: daybreakFailureSchema.optional(),
});
export type DaybreakSelection = z.infer<typeof daybreakSelectionSchema>;

export const daybreakRequestFailureSchema = daybreakSelectionSchema.extend({
  requested: z.literal(true),
  phase: z.enum(["unconfirmed", "failed"]),
  failure: daybreakFailureSchema,
});
export type DaybreakRequestFailure = z.infer<typeof daybreakRequestFailureSchema>;

export const daybreakHoldSchema = z.object({
  failure: daybreakRequestFailureSchema,
  sessionId: z.string().min(1),
  deviceId: z.string().min(1).optional(),
  heldAt: z.number().finite(),
});
export type DaybreakHold = z.infer<typeof daybreakHoldSchema>;

export const daybreakRetrySchema = z.object({
  requestId: z.string().min(1),
  sessionId: z.string().min(1),
});
export type DaybreakRetry = z.infer<typeof daybreakRetrySchema>;

export function matchesDaybreakRetry(hold: DaybreakHold, retry?: DaybreakRetry): boolean {
  return retry?.requestId === hold.failure.requestId && retry.sessionId === hold.sessionId;
}

/** Absence is not an empty offer, and a failed refresh does not renew an old reading. */
export const daybreakDiscoverySchema = z.object({
  accountId: z.string(),
  modelId: z.string(),
  readAt: z.number(),
  state: z.enum(["absent", "empty", "offered", "unknown", "failed"]),
  programs: z.array(z.string().max(128)).max(64).optional(),
  stale: z.boolean(),
  failedAt: z.number().optional(),
});
export type DaybreakDiscovery = z.infer<typeof daybreakDiscoverySchema>;
export type DaybreakPrograms = Pick<DaybreakDiscovery, "state" | "programs">;

/** A listing describes advertised programs, never permission to use one. */
export function readDaybreakPrograms(value: unknown): DaybreakPrograms {
  if (value === undefined) return { state: "absent" };
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    !value.every((entry) => typeof entry === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(entry))
  )
    return { state: "unknown" };
  const programs = [...new Set<string>(value)];
  return {
    state:
      programs.length === 0
        ? "empty"
        : programs.some((entry) => !["standard", DAYBREAK_BLUE, "daybreak_red"].includes(entry))
          ? "unknown"
          : "offered",
    programs,
  };
}

/** The direct route is the documented first-party API, not a protocol-compatible gateway. */
export function supportsDaybreak(
  model: { provider: string; api: string },
  directUrl?: string,
): boolean {
  if (model.provider === "openai-codex") return model.api === "openai-codex-responses";
  if (
    model.api !== "openai-responses" ||
    (model.provider !== "openai" && !isCustomApiProvider(model.provider)) ||
    !directUrl
  )
    return false;
  try {
    const url = new URL(directUrl);
    return (
      url.protocol === "https:" &&
      url.hostname === "api.openai.com" &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.pathname === "/v1" || url.pathname === "/v1/")
    );
  } catch {
    return false;
  }
}
