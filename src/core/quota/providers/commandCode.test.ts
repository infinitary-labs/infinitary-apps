import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import type { QuotaHttp, QuotaRequest, QuotaResponse } from "../http";
import { COMMAND_CODE_API_BASE, commandCodePlanInfo, fetchCommandCodeQuota } from "./commandCode";

/**
 * The Command Code meter. The shape is the billing surface Command Code's
 * CLI `/usage` and the installed app's usage panel read (whoami, billing
 * credits, subscriptions and usage summary), which the provider also
 * answers on the higher-traffic `/alpha` prefix.
 */
const NOW = Date.parse("2026-12-29T12:00:00.000Z");

const WHOAMI = { success: true, user: { id: "usr_1" }, org: { id: "org_1", name: "Personal" } };
const CREDITS = {
  credits: {
    belowThreshold: false,
    creditThreshold: 0,
    monthlyCredits: 45.97,
    purchasedCredits: 2,
    freeCredits: 0,
    planId: "individual-goat",
  },
  windowLimits: {
    limited: true,
    fiveHour: {
      used: 7,
      cap: 14,
      exceeded: false,
      resetAt: Date.parse("2026-12-29T15:00:00.000Z"),
    },
    weekly: {
      used: 35,
      cap: 35,
      exceeded: true,
      resetAt: Date.parse("2027-01-04T00:00:00.000Z"),
    },
  },
};
const SUBSCRIPTION = {
  success: true,
  data: {
    planId: "individual_goat_monthly",
    status: "active",
    currentPeriodStart: "2026-12-01T00:00:00.000Z",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
  },
};
const SUMMARY = { success: true, data: { totalCost: 7.03, totalRequests: 12 } };

type Reply = { status?: number; json?: unknown };

function stubHttp(replies: Record<string, Reply>): {
  http: QuotaHttp;
  calls: { url: string; init: QuotaRequest }[];
} {
  const calls: { url: string; init: QuotaRequest }[] = [];
  return {
    calls,
    http: async (url, init) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      const reply = replies[path] ?? { status: 404, json: { error: { code: "NOT_FOUND" } } };
      return { status: reply.status ?? 200, json: reply.json } as QuotaResponse;
    },
  };
}

const DOCUMENTED = () =>
  stubHttp({
    "/v1/whoami": { json: WHOAMI },
    "/v1/billing/credits": { json: CREDITS },
    "/v1/billing/subscriptions": { json: SUBSCRIPTION },
    "/v1/usage/summary": { json: SUMMARY },
  });

describe("fetchCommandCodeQuota", () => {
  it("reads Command Code's own billing answer, with the studio key and the organization", async () => {
    const { http, calls } = DOCUMENTED();
    const outcome = await fetchCommandCodeQuota(http, { apiKey: "sk-studio" }, NOW);
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      "/v1/whoami",
      "/v1/billing/credits",
      "/v1/billing/subscriptions",
      "/v1/usage/summary",
    ]);
    expect(new URL(calls[0].url).searchParams.get("limits")).toBe("1");
    expect(new URL(calls[1].url).searchParams.get("orgId")).toBe("org_1");
    expect(new URL(calls[2].url).searchParams.get("orgId")).toBe("org_1");
    expect(new URL(calls[3].url).searchParams.get("since")).toBe("2026-12-01T00:00:00.000Z");
    for (const call of calls)
      expect(call.init.headers).toMatchObject({
        Accept: "application/json",
        Authorization: "Bearer sk-studio",
      });
    expect(calls[0].url).toBe(`${COMMAND_CODE_API_BASE}/v1/whoami?limits=1`);
    expect(outcome).toMatchObject({
      status: "ok",
      plan: "GOAT",
      credits: { state: "available", balance: "$47.97" },
    });
    expect(
      outcome.windows.map((window) => ({
        id: window.id,
        label: window.label,
        left: window.percentRemaining,
        resetsAt: window.resetsAtMs,
      })),
    ).toEqual([
      {
        id: "five_hour",
        label: "session",
        left: 50,
        resetsAt: Date.parse("2026-12-29T15:00:00.000Z"),
      },
      {
        id: "weekly",
        label: "weekly",
        left: 0,
        resetsAt: Date.parse("2027-01-04T00:00:00.000Z"),
      },
      {
        id: "monthly",
        label: "monthly",
        left: (45.97 / 70) * 100,
        resetsAt: Date.parse("2027-01-01T00:00:00.000Z"),
      },
    ]);
  });

  it("shows the rolling windows alone when the key has no active plan subscription", async () => {
    const { http } = stubHttp({
      "/v1/whoami": { json: WHOAMI },
      "/v1/billing/credits": {
        json: {
          credits: { monthlyCredits: 0, purchasedCredits: 5, freeCredits: 0 },
          windowLimits: CREDITS.windowLimits,
        },
      },
      "/v1/billing/subscriptions": { json: { success: true, data: null } },
      "/v1/usage/summary": { json: SUMMARY },
    });
    const outcome = await fetchCommandCodeQuota(http, { apiKey: "sk-studio" }, NOW);
    expect(outcome.windows.map((window) => window.id)).toEqual(["five_hour", "weekly"]);
    expect(outcome).toMatchObject({
      status: "ok",
      credits: { state: "available", balance: "$5.00" },
    });
    expect(outcome.plan).toBeUndefined();
  });

  it("shows the monthly window when an active plan names its included credits", async () => {
    const { http } = stubHttp({
      "/v1/whoami": { json: WHOAMI },
      "/v1/billing/credits": {
        json: {
          credits: {
            monthlyCredits: 0,
            purchasedCredits: 0,
            freeCredits: 0,
            planId: "individual_pro",
          },
          windowLimits: CREDITS.windowLimits,
        },
      },
      "/v1/billing/subscriptions": {
        json: { success: true, data: { ...SUBSCRIPTION.data, planId: "individual_pro" } },
      },
      "/v1/usage/summary": { json: SUMMARY },
    });
    const outcome = await fetchCommandCodeQuota(http, { apiKey: "sk-studio" }, NOW);
    expect(outcome.windows.map((window) => [window.id, window.percentRemaining])).toEqual([
      ["five_hour", 50],
      ["weekly", 0],
      ["monthly", 0],
    ]);
    expect(outcome.credits).toEqual({ state: "spent", balance: "$0.00" });
    expect(outcome.plan).toBe("Pro");
  });

  it("says the Go plan works only in Command Code on Command Code's upgrade_required refusal", async () => {
    const { http } = stubHttp({
      "/v1/whoami": { json: WHOAMI },
      "/v1/billing/credits": {
        status: 403,
        json: {
          error: {
            code: "upgrade_required",
            type: "upgrade_required",
            message: "You're on the Go plan, which works only in Command Code: no Provider API.",
          },
        },
      },
    });
    expect(await fetchCommandCodeQuota(http, { apiKey: "sk-go" }, NOW)).toEqual({
      status: "unavailable",
      windows: [],
      reason: "no_entitlement",
      detail: m.accountsQuotaCommandCodeNoPlan(),
    });
  });

  it("asks to sign in again only on a 401", async () => {
    const { http } = stubHttp({ "/v1/whoami": { status: 401 } });
    expect(await fetchCommandCodeQuota(http, { apiKey: "sk-wrong" }, NOW)).toMatchObject({
      status: "auth_required",
      reason: "vendor_rejected",
    });
  });

  it("refuses an answer whose shape it does not know, leaving the last good reading", async () => {
    const { http } = stubHttp({
      "/v1/whoami": { json: WHOAMI },
      "/v1/billing/credits": { json: { unexpected: true } },
      "/v1/billing/subscriptions": { json: { data: null } },
      "/v1/usage/summary": { json: SUMMARY },
    });
    expect(await fetchCommandCodeQuota(http, { apiKey: "sk-studio" }, NOW)).toEqual({
      status: "unavailable",
      windows: [],
      reason: "schema_unrecognized",
    });
  });

  it("does not call the API without a stored key", async () => {
    const { http, calls } = DOCUMENTED();
    expect(await fetchCommandCodeQuota(http, {}, NOW)).toEqual({
      status: "unavailable",
      windows: [],
      reason: "credential_unavailable",
    });
    expect(calls).toEqual([]);
  });
});

describe("commandCodePlanInfo", () => {
  it("matches the longest plan id prefix, with underscores read as hyphens", () => {
    expect(commandCodePlanInfo("individual-goat")).toEqual({ name: "GOAT", monthlyCredits: 70 });
    expect(commandCodePlanInfo("individual_goat_2026")).toEqual({
      name: "GOAT",
      monthlyCredits: 70,
    });
    expect(commandCodePlanInfo("individual_pro_v1")).toEqual({ name: "Pro", monthlyCredits: 80 });
    expect(commandCodePlanInfo("teams-pro")).toEqual({ name: "Teams Pro", monthlyCredits: 40 });
    expect(commandCodePlanInfo("individual-unknown")).toBeUndefined();
    expect(commandCodePlanInfo(undefined)).toBeUndefined();
  });
});
