import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { EMPTY_QUOTA_TEXT } from "../../src/renderer/src/settings/subscriptionsWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { STARTER_SLOTS } from "../../src/shared/modelSlots";
import { COMMAND_CODE_PROVIDER_ID, catalogEntry } from "../../src/shared/providers";
import {
  beginAnthropicStream,
  finishAnthropicStream,
  writeAnthropicText,
} from "../helpers/anthropicDialect";
import { scratchDir } from "../helpers/scratchDirs";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountStore,
  seedMockModelCatalog,
} from "./accountFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { levelLane, modelPill, openModelsBoard } from "./modelsBoard";
import { heroShot, regionShot } from "./pictures";
import { claudeStarter } from "./starters";
import { pressKey, typeInto } from "./windowKeys";

/**
 * Command Code as a built-in subscription: its chip asks only for a Studio
 * key and says where the key is; a CMD_API_KEY or COMMAND_CODE_API_KEY on
 * the computer signs nothing in; the account's models start in the levels
 * the plan names; and its allowance is read from Command Code's billing
 * endpoints with the account's own Studio key. A local stand-in answers the
 * shapes Command Code's CLI `/usage` and usage panel read; nothing here
 * reaches Command Code.
 */

const ENVIRONMENT_KEY = "cc-key-from-the-environment";
const LIVE_KEY = "sk-studio-pasted";
const GO_KEY = "sk-studio-go-plan";
const WRONG_KEY = "sk-studio-revoked";

const LIVE = "acct_command_code_live";
const GO_PLAN = "acct_command_code_go";
const WRONG = "acct_command_code_wrong";
const SIGNED_OUT = "acct_command_code_signed_out";

type StandIn = { server: Server; url: string; seen: string[] };

async function standInUsage(): Promise<StandIn> {
  const stand: StandIn = { server: createServer(), url: "", seen: [] };
  stand.server.on("request", (request: IncomingMessage, response) => {
    const bearer = (request.headers.authorization ?? "").replace(/^Bearer /, "");
    const path = (request.url ?? "").split("?")[0] ?? "";
    if (path.startsWith("/v1/")) stand.seen.push(bearer);
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (bearer === WRONG_KEY || (bearer !== LIVE_KEY && bearer !== GO_KEY)) {
      reply(401, { success: false, error: { code: "UNAUTHORIZED", status: 401 } });
      return;
    }
    if (bearer === GO_KEY) {
      reply(403, {
        error: {
          code: "upgrade_required",
          type: "upgrade_required",
          message: "You're on the Go plan, which works only in Command Code: no Provider API.",
        },
      });
      return;
    }
    const at = (hours: number) => Date.now() + hours * 3600 * 1000;
    if (path === "/v1/whoami")
      return reply(200, { success: true, user: { id: "usr_1" }, org: { id: "org_1" } });
    if (path === "/v1/billing/credits")
      return reply(200, {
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
          fiveHour: { used: 7, cap: 14, exceeded: false, resetAt: at(3) },
          weekly: { used: 10.5, cap: 35, exceeded: false, resetAt: at(70) },
        },
      });
    if (path === "/v1/billing/subscriptions")
      return reply(200, {
        success: true,
        data: {
          planId: "individual-goat",
          status: "active",
          currentPeriodStart: new Date(Date.now() - 86400000).toISOString(),
          currentPeriodEnd: at(29 * 24),
        },
      });
    reply(404, { success: false });
  });
  await new Promise<void>((resolve) => stand.server.listen(0, "127.0.0.1", resolve));
  const { port } = stand.server.address() as AddressInfo;
  stand.url = `http://127.0.0.1:${port}`;
  return stand;
}

function seedCommandCode(userDataDir: string, accounts: { id: string; key?: string }[]) {
  for (const account of accounts) {
    seedAccountStore(userDataDir, COMMAND_CODE_PROVIDER_ID, account.id, {
      recursive: true,
      mode: 0o700,
    });
    seedAccountAuth(
      userDataDir,
      COMMAND_CODE_PROVIDER_ID,
      account.id,
      account.key ? { [COMMAND_CODE_PROVIDER_ID]: { type: "api_key", key: account.key } } : {},
      { mode: 0o600 },
    );
  }
  seedAccountRegistry(
    userDataDir,
    accounts.map((account, index) => ({
      id: account.id,
      providerId: COMMAND_CODE_PROVIDER_ID,
      kind: "api_key",
      label: `Command Code ${index + 1}`,
      enabled: true,
      createdAt: Date.parse("2026-12-29T00:00:00Z") + index,
    })),
    {},
    { mode: 0o600 },
  );
}

async function openIntelligence(app: LaunchedApp) {
  await app.page.getByRole("button", { name: "Settings" }).click();
  await app.page.getByRole("tab", { name: "Intelligence" }).click();
}

function accountRow(app: LaunchedApp, accountId: string) {
  return app.page.locator(`[data-account-row="${accountId}"]`);
}

test.describe("Command Code", () => {
  let app: LaunchedApp | undefined;
  let usage: StandIn | undefined;

  test.afterEach(async () => {
    await app?.close();
    app = undefined;
    const server = usage?.server;
    usage = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test("the chip asks only for a Studio key, and the pasted key, never the computer's, signs in and reads the allowance", async () => {
    test.setTimeout(180_000);
    usage = await standInUsage();
    app = await launchApp({
      env: {
        INFINITARY_COMMAND_CODE_USAGE_URL: usage.url,
        CMD_API_KEY: ENVIRONMENT_KEY,
        COMMAND_CODE_API_KEY: ENVIRONMENT_KEY,
      },
    });
    const { page } = app;
    await resizeWindow(app.app, page, { width: 1180, height: 760 });
    const gate = page.locator("[data-first-run-gate]");
    await expect(gate).toHaveAttribute("data-first-run-gate", "open", { timeout: 20_000 });
    await pressKey(page.locator('[data-gate-choice="here"]'), "Enter");

    const chip = gate.locator(`[data-connect-provider="${COMMAND_CODE_PROVIDER_ID}"]`);
    await expect(chip).toHaveText(catalogEntry(COMMAND_CODE_PROVIDER_ID)?.name as string);
    await pressKey(chip, "Enter");

    // Only a Studio key: no endpoint, model or protocol fields and no browser question.
    const keyField = gate.locator('input[type="password"]');
    await expect(keyField).toBeFocused();
    await expect(gate.locator("[data-connect-method]")).toHaveCount(0);
    await expect(gate.locator("[data-connect-key-where]")).toHaveText(
      m.accountsConnectKeyWhere({ site: "Command Code Studio", provider: "Command Code" }),
    );
    await expect(
      gate.locator('input[name="baseUrl"], input[name="api"], [data-connect-field]'),
    ).toHaveCount(0);
    await typeInto(keyField, LIVE_KEY);
    await pressKey(keyField, "Enter");
    await expect(gate).toHaveCount(0, { timeout: 30_000 });

    await openIntelligence(app);
    const row = page.locator("[data-account-row]").filter({ hasText: "Command Code" });
    for (const label of ["session", "weekly", "monthly"]) {
      await expect(row.getByText(label, { exact: true })).toBeVisible({ timeout: 30_000 });
    }
    await expect(
      row.getByText(m.settingsSubscriptionsCreditsCommandCodeBalance({ balance: "$47.97" })),
    ).toBeVisible();
    await regionShot(row, test.info().outputPath("command-code-account-row.png"));
    await heroShot(app.app, page, { region: row, name: "command-code-subscription" });
    expect(new Set(usage.seen)).toEqual(new Set([LIVE_KEY]));

    const models = await openModelsBoard(page);
    const starters = Object.entries(STARTER_SLOTS[COMMAND_CODE_PROVIDER_ID] ?? {});
    expect(starters.length).toBeGreaterThan(0);
    for (const [model, slots] of starters) {
      for (const slot of slots) {
        await expect(modelPill(models, slot, `${COMMAND_CODE_PROVIDER_ID}/${model}`)).toBeVisible();
      }
    }
    await expect(
      levelLane(models, "premium").locator('[data-model-row^="command-code/"]'),
    ).toHaveCount(0);
  });

  test("a Go-plan key, a refused key and a row with no key each say so, and the computer's key answers none", async () => {
    test.setTimeout(180_000);
    usage = await standInUsage();
    const userDataDir = scratchDir("infinitary-e2e-");
    seedCommandCode(userDataDir, [
      { id: LIVE, key: LIVE_KEY },
      { id: GO_PLAN, key: GO_KEY },
      { id: WRONG, key: WRONG_KEY },
      { id: SIGNED_OUT },
    ]);
    app = await launchApp({
      userDataDir,
      env: {
        INFINITARY_COMMAND_CODE_USAGE_URL: usage.url,
        CMD_API_KEY: ENVIRONMENT_KEY,
        COMMAND_CODE_API_KEY: ENVIRONMENT_KEY,
      },
    });
    await resizeWindow(app.app, app.page, { width: 1180, height: 900 });
    await openIntelligence(app);

    const live = accountRow(app, LIVE);
    await expect(live.getByText("session", { exact: true })).toBeVisible({ timeout: 30_000 });

    const go = accountRow(app, GO_PLAN);
    await expect(go.getByText(m.accountsQuotaCommandCodeNoPlan())).toBeVisible({ timeout: 30_000 });
    await expect(go.getByText(EMPTY_QUOTA_TEXT.signInAgain)).toHaveCount(0);
    await regionShot(go, test.info().outputPath("command-code-go-plan.png"));

    const wrong = accountRow(app, WRONG);
    await expect(wrong.getByText(EMPTY_QUOTA_TEXT.signInAgain)).toBeVisible({ timeout: 30_000 });
    await regionShot(wrong, test.info().outputPath("command-code-refused-key.png"));

    const signedOut = accountRow(app, SIGNED_OUT);
    await expect(signedOut.getByRole("button", { name: "Sign in" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(signedOut.getByText("session", { exact: true })).toHaveCount(0);
    await regionShot(signedOut, test.info().outputPath("command-code-signed-out.png"));
    expect(usage.seen).not.toContain(ENVIRONMENT_KEY);
    expect(new Set(usage.seen)).toEqual(new Set([LIVE_KEY, GO_KEY, WRONG_KEY]));
  });
  test("a Command Code turn carries one stable CommandCode-Session-Id for the conversation", async () => {
    test.setTimeout(180_000);
    usage = await standInUsage();
    const turnText = "Hello Command Code";
    const seen: (string | string[] | undefined)[] = [];
    const modelLists: (string | string[] | undefined)[] = [];
    const starter = claudeStarter("low");
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        const path = request.url ?? "";
        if (request.method === "GET" && path.includes("/provider/v1/models")) {
          modelLists.push(request.headers.authorization);
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ data: [starter] }));
          return;
        }
        if (request.method !== "POST") {
          response.writeHead(503);
          response.end();
          return;
        }
        // The correction decision opens a one-shot Pi question session of its own,
        // so its session ID differs from the conversation's; judge only requests
        // carrying the conversation's turn text and not that question's facts.
        if (body.includes(turnText) && !body.includes("latest_captain_reply")) {
          seen.push(request.headers["commandcode-session-id"]);
        }
        if (!path.includes("/messages")) {
          response.writeHead(500, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { type: "server_error", message: "stub" } }));
          return;
        }
        beginAnthropicStream(response, 1, seen.length);
        writeAnthropicText(response, 0, "OK");
        finishAnthropicStream(response, "end_turn", 1);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    try {
      const userDataDir = scratchDir("infinitary-e2e-");
      seedCommandCode(userDataDir, [{ id: LIVE, key: LIVE_KEY }]);
      seedMockModelCatalog(
        userDataDir,
        JSON.stringify({ providers: { "command-code": { baseUrl: `${base}/provider` } } }),
      );
      app = await launchApp({
        userDataDir,
        env: {
          INFINITARY_COMMAND_CODE_USAGE_URL: usage.url,
          INFINITARY_COMMAND_CODE_MODELS_URL: `${base}/provider/v1/models`,
        },
      });
      await openIntelligence(app);
      await expect.poll(() => modelLists.length, { timeout: 30_000 }).toBeGreaterThan(0);
      for (const authorization of modelLists) expect(authorization).toBe(`Bearer ${LIVE_KEY}`);
      seen.length = 0;
      await app.page.evaluate((text) => {
        void window.infinitary.conversation.send(text).catch(() => {});
      }, turnText);
      await expect.poll(() => seen.length, { timeout: 30_000 }).toBeGreaterThan(0);
      const first = seen[0];
      expect(typeof first === "string" && first.length > 0).toBe(true);
      for (const header of seen) expect(header).toBe(first);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
