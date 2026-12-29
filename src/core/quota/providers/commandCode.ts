import * as m from "@shared/i18n/messages.generated";
import type { QuotaWindowView } from "@shared/quota";
import type { ManagedAuth } from "../auth";
import { type QuotaHttp, requestHeaders } from "../http";
import { asNumber, asRecord, asString, clampPercent } from "../json";
import {
  CREDENTIAL_UNAVAILABLE,
  failureFromResponse,
  type ProviderOutcome,
  succeeded,
} from "../outcome";
import {
  buildWindow,
  parseTimestamp,
  SESSION_WINDOW_SECONDS,
  WEEKLY_WINDOW_SECONDS,
} from "../pace";

/**
 * The Command Code usage reading the CLI `/usage` command and the personal
 * usage panel show, read with the account's stored Studio key. The API lives
 * at https://api.commandcode.ai:
 *
 *   GET /v1/whoami?limits=1
 *   GET /v1/billing/credits[?orgId=…]
 *   GET /v1/billing/subscriptions[?orgId=…]
 *   GET /v1/usage/summary[?orgId=…&since=…]
 *
 * Credits answers `{credits:{monthlyCredits,purchasedCredits,freeCredits},
 * windowLimits:{limited,fiveHour:{used,cap,exceeded,resetAt},weekly:{…}}}`;
 * subscriptions answers `{success:true,data:{planId,status,
 * currentPeriodStart,currentPeriodEnd}}`; whoami names the organization to
 * scope the other reads. The API is separate from the Provider API models
 * page, so an answer with no meter this parser knows is refused
 * (`schema_unrecognized`) and the last good reading stays.
 */
export const COMMAND_CODE_API_BASE = "https://api.commandcode.ai";

/** The plan ids' included monthly credits, from the CLI's plan table. */
const PLAN_TOTAL_CREDITS: Readonly<Record<string, number>> = {
  "individual-go": 10,
  "individual-go-v1": 10,
  "individual-goat": 70,
  "individual-pro": 30,
  "individual-pro-v1": 80,
  "individual-provider": 15,
  "individual-max": 150,
  "individual-ultra": 300,
  "teams-pro": 40,
};

// i18n-exempt: a plan's own name
const PLAN_NAMES: Readonly<Record<string, string>> = {
  "individual-go": "Go",
  "individual-go-v1": "Go",
  "individual-goat": "GOAT",
  "individual-pro": "Pro",
  "individual-pro-v1": "Pro",
  "individual-provider": "Provider",
  "individual-max": "Max",
  "individual-ultra": "Ultra",
  "teams-pro": "Teams Pro",
};

const PLAN_IDS_BY_LENGTH = Object.keys(PLAN_TOTAL_CREDITS).sort((a, b) => b.length - a.length);

/** Subscription statuses under which the plan's monthly credits are live. */
const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due"]);

export type CommandCodePlanInfo = { name: string; monthlyCredits: number };

/** The plan a Command Code `planId` names, matching longest prefix first. */
export function commandCodePlanInfo(planId: string | undefined): CommandCodePlanInfo | undefined {
  if (!planId) return undefined;
  const normalized = planId.toLowerCase().replace(/_/g, "-");
  const matchedId = PLAN_IDS_BY_LENGTH.find((id) => normalized.startsWith(id));
  if (!matchedId) return undefined;
  return {
    name: PLAN_NAMES[matchedId] ?? matchedId,
    monthlyCredits: PLAN_TOTAL_CREDITS[matchedId] ?? 0,
  };
}

function endpoint(base: string, path: string, query: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, value);
  const qs = search.toString();
  return `${base.replace(/\/+$/u, "")}${path}${qs ? `?${qs}` : ""}`;
}

/** The machine error code of a Command Code refusal, OpenAI or Anthropic envelope. */
function errorCode(json: unknown): string | undefined {
  const root = asRecord(json);
  const error = asRecord(root?.error);
  return (
    asString(error?.code) ?? asString(error?.type) ?? asString(root?.code) ?? asString(root?.type)
  );
}

function isGoPlanRefusal(status: number, json: unknown): boolean {
  return status === 403 && errorCode(json) === "upgrade_required";
}

function goPlanOutcome(): ProviderOutcome {
  return {
    status: "unavailable",
    windows: [],
    reason: "no_entitlement",
    detail: m.accountsQuotaCommandCodeNoPlan(),
  };
}

type WindowLimit = { used: number; cap: number; exceeded: boolean; resetAt?: number };

function windowLimit(value: unknown): WindowLimit | undefined {
  const row = asRecord(value);
  if (!row) return undefined;
  const used = asNumber(row.used);
  const cap = asNumber(row.cap);
  if (used === undefined || cap === undefined || cap <= 0) return undefined;
  const resetAt = parseTimestamp(row.resetAt);
  return {
    used: Math.max(0, used),
    cap,
    exceeded: row.exceeded === true,
    ...(resetAt !== undefined ? { resetAt } : {}),
  };
}

function limitWindow(
  id: string,
  label: string,
  seconds: number,
  limit: WindowLimit | undefined,
  now: number,
): QuotaWindowView | undefined {
  if (!limit) return undefined;
  const usedPercent = clampPercent((limit.used / limit.cap) * 100);
  return buildWindow({
    id,
    label,
    percentRemaining: limit.exceeded ? 0 : Math.max(0, 100 - usedPercent),
    ...(limit.resetAt !== undefined ? { resetsAtMs: limit.resetAt } : {}),
    windowSeconds: seconds,
    now,
  });
}

export async function fetchCommandCodeQuota(
  http: QuotaHttp,
  auth: ManagedAuth,
  now: number,
  apiBase: string = COMMAND_CODE_API_BASE,
): Promise<ProviderOutcome> {
  if (!auth.apiKey && !auth.headers) return CREDENTIAL_UNAVAILABLE;
  const headers = requestHeaders(auth, { Accept: "application/json" });

  const whoami = await http(endpoint(apiBase, "/v1/whoami", { limits: "1" }), { headers });
  if (isGoPlanRefusal(whoami.status, whoami.json)) return goPlanOutcome();
  if (!succeeded(whoami)) return failureFromResponse(whoami);
  const orgId = asString(asRecord(asRecord(whoami.json)?.org)?.id);

  const creditsReply = await http(endpoint(apiBase, "/v1/billing/credits", { orgId }), {
    headers,
  });
  if (isGoPlanRefusal(creditsReply.status, creditsReply.json)) return goPlanOutcome();
  if (!succeeded(creditsReply)) return failureFromResponse(creditsReply);

  const subscriptionReply = await http(endpoint(apiBase, "/v1/billing/subscriptions", { orgId }), {
    headers,
  });
  if (isGoPlanRefusal(subscriptionReply.status, subscriptionReply.json)) return goPlanOutcome();
  if (!succeeded(subscriptionReply)) return failureFromResponse(subscriptionReply);
  // A subscription is optional for pay-as-you-go accounts, but a malformed
  // answer is never guessed into a plan.
  const subscriptionRoot = asRecord(subscriptionReply.json);
  if (!subscriptionRoot) return unrecognized();
  const subscriptionData = subscriptionRoot.data ?? null;
  if (subscriptionData !== null && !asRecord(subscriptionData)) return unrecognized();
  const subscription = asRecord(subscriptionData);
  const creditRow = asRecord(asRecord(creditsReply.json)?.credits);
  const planId = asString(subscription?.planId) ?? asString(creditRow?.planId);
  const plan = commandCodePlanInfo(planId);

  const periodStart = asString(subscription?.currentPeriodStart);
  const summaryReply = await http(
    endpoint(apiBase, "/v1/usage/summary", { orgId, since: periodStart }),
    { headers },
  );
  if (isGoPlanRefusal(summaryReply.status, summaryReply.json)) return goPlanOutcome();
  if (summaryReply.status === 401) return failureFromResponse(summaryReply);

  const creditsRoot = asRecord(creditsReply.json);
  const monthly = asNumber(creditRow?.monthlyCredits);
  const purchased = asNumber(creditRow?.purchasedCredits);
  const free = asNumber(creditRow?.freeCredits);
  if (monthly === undefined || purchased === undefined || free === undefined) return unrecognized();

  const windows: QuotaWindowView[] = [];
  const limits = asRecord(creditsRoot?.windowLimits);
  const fiveHour = limitWindow(
    "five_hour",
    "session",
    SESSION_WINDOW_SECONDS,
    windowLimit(limits?.fiveHour),
    now,
  );
  if (fiveHour) windows.push(fiveHour);
  const weekly = limitWindow(
    "weekly",
    "weekly",
    WEEKLY_WINDOW_SECONDS,
    windowLimit(limits?.weekly),
    now,
  );
  if (weekly) windows.push(weekly);

  const subscriptionStatus = asString(subscription?.status);
  const activePlan =
    plan && plan.monthlyCredits > 0 && ACTIVE_SUBSCRIPTION_STATUSES.has(subscriptionStatus ?? "")
      ? plan
      : undefined;
  if (activePlan) {
    const monthlyRemaining = Math.min(activePlan.monthlyCredits, Math.max(0, monthly));
    const resetsAtMs = parseTimestamp(subscription?.currentPeriodEnd);
    windows.push(
      buildWindow({
        id: "monthly",
        label: "monthly",
        percentRemaining: clampPercent((monthlyRemaining / activePlan.monthlyCredits) * 100),
        ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
        now,
      }),
    );
  }
  if (windows.length === 0) return unrecognized();

  const remaining = Math.max(0, monthly) + Math.max(0, purchased) + Math.max(0, free);
  return {
    status: "ok",
    windows,
    ...(plan ? { plan: plan.name } : {}),
    credits: {
      state: remaining > 0 ? "available" : "spent",
      balance: `$${remaining.toFixed(2)}`,
    },
  };
}

function unrecognized(): ProviderOutcome {
  return { status: "unavailable", windows: [], reason: "schema_unrecognized" };
}
