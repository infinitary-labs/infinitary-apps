import { readFileSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { decisionConnectionFile } from "./decisionConnectionFile";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { openModelsBoard } from "./modelsBoard";
import { heroShot, regionShot } from "./pictures";
import { seedQuotaFixture } from "./quotaFixtures";
import { readSavedData } from "./savedData";
import { starterFor } from "./starters";
import { pressKey } from "./windowKeys";

for (const source of ["form", "file"] as const) {
  // The custom decision API must work from Decisions and the connection file.
  test(`a custom decision model from the ${source} answers only after approval`, async () => {
    const info = test.info();
    const calls: unknown[] = [];
    let throttle = false;
    const server = createServer(async (request, response) => {
      const bytes: Buffer[] = [];
      for await (const chunk of request) bytes.push(chunk);
      const body = JSON.parse(Buffer.concat(bytes).toString("utf8"));
      calls.push({
        method: request.method,
        path: request.url,
        header: request.headers["x-project-id"],
        body,
      });
      if (throttle) {
        response.writeHead(429, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Request limit reached" }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: "decision-latest",
          answers: {
            check: {
              type: "choice",
              choice: "color",
              confidence: 0.97,
              probabilities: { color: 0.97 },
            },
          },
          usage: { input_tokens: 250, output_tokens: 20, cost: 0.5 },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No loopback listener");
      const endpointPath = source === "form" ? "/typesafe/v1/systemone" : "/decide/";
      const endpointUrl = `http://localhost:${address.port}${endpointPath}`;
      const name = "Support decisions";
      const id = "decision-latest";
      const model = "Support triage";
      const written = JSON.stringify({
        decisionProviders: {
          support: {
            name,
            endpointUrl,
            api: "typesafe-system-one",
            headers: { "x-project-id": "support-triage" },
            models: [{ id, name: model, cost: { input: 2, output: 5 } }],
          },
        },
      });
      const userDataDir = scratchDir("custom-decisions-desktop-");
      const account = "acct_support_models";
      seedAccountStore(userDataDir, "openai-codex", account);
      seedAccountAuth(userDataDir, "openai-codex", account, {
        "openai-codex": {
          type: "oauth",
          access: "stand-in-access",
          refresh: "stand-in-refresh",
          expires: Date.now() + 86_400_000,
        },
      });
      seedAccountRegistry(userDataDir, [
        {
          id: account,
          providerId: "openai-codex",
          label: "Personal",
          kind: "subscription_oauth",
          createdAt: Date.now(),
          enabled: true,
        },
      ]);
      const readAt = new Date().toISOString();
      const quota = seedQuotaFixture(
        scratchDir("custom-decisions-quota-"),
        {
          generatedAt: readAt,
          fetchedAt: Date.parse(readAt),
          providers: [
            {
              provider: "codex",
              accountId: account,
              accountLabel: "Personal",
              label: "Codex",
              status: "ok",
              stale: false,
              windows: [{ id: "weekly", label: "weekly", percentRemaining: 62 }],
            },
          ],
        },
        {
          generatedAt: readAt,
          models: [
            { provider: "codex", id: starterFor("openai-codex", "medium"), label: "Codex starter" },
          ],
        },
      );
      const launched = await launchApp({
        userDataDir,
        env: { INFINITARY_QUOTA_FIXTURE_DIR: quota },
        prepareHome: decisionConnectionFile(source === "file" ? written : '{"providers":{}}'),
      });
      try {
        const { app, page } = launched;
        const path = join(launched.homeDir, "InfWorkflow", "models.json");
        await page.evaluate((file) => window.infinitary.accounts.custom.setFile(file), path);
        await resizeWindow(app, page, { width: 1280, height: 1000 });
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        await page.getByRole("tab", { name: "Intelligence" }).click();
        const models = await openModelsBoard(page);
        const decisions = page.locator('[data-slot-group="decisions"]');
        if (source === "form") {
          const add = decisions.getByRole("button", { name: "Add custom decision API" });
          await pressKey(add, "Enter");
          const dialog = page.getByRole("dialog", { name: "Add custom decision API" });
          await dialog.getByLabel("Name", { exact: true }).fill(name);
          await dialog.getByLabel("Address", { exact: true }).fill(endpointUrl);
          const http = dialog.getByRole("checkbox", { name: /^Send over unencrypted HTTP/u });
          await http.check();
          await dialog.getByRole("checkbox", { name: "Use the full endpoint URL" }).check();
          await expect(http).not.toBeChecked();
          await dialog.getByRole("button", { name: "Add header" }).click();
          await dialog.getByRole("button", { name: "Add header" }).click();
          await dialog.getByRole("button", { name: "Remove header" }).last().click();
          await dialog.getByLabel("Header name").fill("x-project-id");
          await dialog.getByLabel("Header value").fill("support-triage");
          await dialog.getByLabel("Model ID").fill(id);
          await dialog.getByLabel("Display name").fill(model);
          await dialog.getByLabel("Input", { exact: true }).fill("2");
          await dialog.getByLabel("Output", { exact: true }).fill("5");
          const save = dialog.getByRole("button", { name: "Save", exact: true });
          await expect(save).toBeDisabled();
          await http.check();
          await regionShot(dialog, info.outputPath("custom-decision-form.png"));
          await save.click();
          await expect(dialog).toBeHidden();
        } else {
          const pending = decisions.locator('[data-custom-decision-state="pending"]');
          await expect(pending).toHaveAccessibleName(`${name}, Not approved yet`);
          await regionShot(pending, info.outputPath("custom-decision-file-pending.png"));
          expect(calls).toEqual([]);
          await pending.getByRole("button", { name: "Approve", exact: true }).click();
          const approval = page.getByRole("dialog", { name: `Approve ${name}` });
          await expect(approval).toContainText(endpointUrl);
          await expect(approval).toContainText("x-project-id");
          await expect(approval).not.toContainText("support-triage");
          await approval.getByRole("checkbox").check();
          await regionShot(approval, info.outputPath("custom-decision-file-approval.png"));
          await approval.getByRole("button", { name: "Approve", exact: true }).click();
          await expect(pending).toHaveCount(0);
        }
        const row = decisions.locator('[data-decision-provider^="custom-decision-"]');
        await expect(row).toContainText(name);
        await row.getByRole("radio").click();
        const modelChoice = row.getByRole("button", {
          name: `${model} $2.00 input / $5.00 output per million tokens`,
        });
        await modelChoice.click();
        const consent = page.getByRole("dialog", { name: `Turn on ${model} through ${name}` });
        await expect(consent).toContainText(
          m.settingsDecisionsCustomEstimatedCost({ inputPrice: "2.00", outputPrice: "5.00" }),
        );
        expect(calls).toEqual([]);
        await regionShot(consent, info.outputPath(`custom-decision-${source}-consent.png`));
        if (source === "form")
          await heroShot(app, page, {
            region: consent,
            name: "custom-decision-api",
            dir: info.outputPath("hero"),
          });
        if (source === "form") {
          throttle = true;
          await consent.getByRole("button", { name: "Turn on", exact: true }).click();
          await expect(row).toContainText(m.settingsDecisionsCheckRateLimited({ provider: name }));
          expect(calls).toHaveLength(1);
          calls.length = 0;
          throttle = false;
          await modelChoice.click();
        }
        await consent.getByRole("button", { name: "Turn on", exact: true }).click();
        await expect(row.getByRole("radio")).toHaveAttribute("aria-checked", "true");
        expect(calls).toEqual([
          {
            method: "POST",
            path: endpointPath,
            header: "support-triage",
            body: expect.objectContaining({
              model: id,
              state: { word: "red" },
              questions: { check: expect.objectContaining({ type: "choice" }) },
            }),
          },
        ]);
        expect(
          readSavedData(launched.userDataDir, (db) =>
            db
              .prepare("SELECT input, output, cost, cost_source FROM usage_events WHERE model = ?")
              .all(id),
          ),
        ).toEqual([
          {
            input: 250,
            output: 20,
            cost: expect.closeTo(0.0006, 10),
            cost_source: "listed-prices",
          },
        ]);
        await expect(
          models.locator("[data-models-board]").locator('[data-model-row$="/decision-latest"]'),
        ).toHaveCount(0);
        await expect(decisions.getByText(model, { exact: false }).first()).toBeVisible();
        expect(await page.evaluate(() => window.infinitary.accounts.custom.list())).toEqual([]);
        const specific = decisions.getByRole("radio", { name: "A specific model" });
        await specific.click();
        const picker = decisions.locator("#fm-decision-picker");
        await expect(picker.getByRole("button").first()).toBeVisible();
        await expect(picker).not.toContainText(model);
        await specific.click();
        await regionShot(decisions, info.outputPath(`custom-decision-${source}-after.png`));
        if (source === "file") {
          expect(readFileSync(path, "utf8")).toBe(written);
          // e2e-fixture: mutation -- Remove the connection file to check that the model is withdrawn.
          unlinkSync(path);
          await expect(row).toHaveCount(0);
          expect(calls).toHaveLength(1);
          await expect(decisions).toContainText(m.settingsDecisionsChosenFallback());
        } else {
          const provider = await row.getAttribute("data-decision-provider");
          if (!provider) throw new Error("Missing custom provider");
          await row.getByRole("button", { name, exact: true }).click();
          await page.getByRole("menuitem", { name: m.accountsCustomApiDisconnect() }).click();
          await expect(row).toHaveCount(0);
          const settings = await page.evaluate(() => window.infinitary.models.decisions());
          expect(settings.settings.answerer).toEqual({ kind: "adapted", offering: "auto" });
          expect(settings.settings.egress).not.toHaveProperty(provider);
        }
      } finally {
        await launched.close();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}
