import { expect, test } from "@playwright/test";
import { BEDROCK_SIGN_IN } from "@shared/providers";
import { customApiBlock, customApiForm, fillCustomApi, saveCustomApi } from "./customApi";
import { startCustomApiFixture } from "./customApiFixture";
import { chooseWhereFirstMateLives } from "./firstLaunch";
import { type LaunchedApp, launchApp } from "./launch";
import { heroShot } from "./pictures";
import { pressKey } from "./windowKeys";

let launched: LaunchedApp | undefined;
let gateway: Awaited<ReturnType<typeof startCustomApiFixture>> | undefined;
test.afterEach(async () => {
  await launched?.close();
  await gateway?.close();
});

test("Kiro gateway discovers and checks a model, while Amazon Bedrock offers its own credentials", async () => {
  const model = "kiro-test-model";
  const key = "synthetic-kiro-gateway-key";
  launched = await launchApp({
    withMockProvider: true,
    modelsJson: () => JSON.stringify({ providers: {} }),
  });
  if (!launched.mockProvider) throw new Error("Missing model stand-in");
  gateway = await startCustomApiFixture(launched.mockProvider.port, undefined, {
    object: "list",
    data: [{ id: model, owned_by: "kiro", context_length: 200000, max_completion_tokens: 32000 }],
  });
  const address = new URL("/v1", gateway.baseUrl).href;
  const { page } = launched;
  const form = customApiForm(page);
  const preset = { name: "Kiro gateway", exact: true };
  await chooseWhereFirstMateLives(page, "here");
  await pressKey(page.locator("[data-first-run-gate]").getByRole("button", preset), "Enter");
  await expect(form.name).toHaveValue("Kiro gateway");
  await expect(form.address).toHaveValue("http://127.0.0.1:8000/v1");
  await expect(form.protocol).toHaveValue("openai-completions");
  await expect(form.key).toHaveValue("");
  await expect(form.name).toBeFocused();
  await expect(form.http).not.toBeChecked();
  const guide = form.form.getByRole("link", { name: "Set up the Kiro gateway", exact: true });
  await expect(guide).toHaveAttribute(
    "href",
    "https://docs.getinfinitary.com/subscriptions-and-quota/#kiro-gateway",
  );
  await expect(form.sendsTo).toContainText("127.0.0.1:8000");
  if (test.info().repeatEachIndex === 0 && process.env.INFINITARY_TASK_EVIDENCE_DIR)
    await heroShot(launched.app, page, {
      region: form.address,
      anchors: [form.form.getByRole("heading"), form.sendsTo],
      name: "kiro-gateway",
    });
  const cancel = form.form.getByRole("button", { name: "Cancel", exact: true });
  await cancel.click();

  const original = await page.evaluate(() => window.infinitary.settings.getAppearance());
  await page.evaluate(
    (appearance) => window.infinitary.settings.setAppearance({ ...appearance, language: "pt-BR" }),
    original,
  );
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  await chooseWhereFirstMateLives(page, "here");
  const gate = page.locator("[data-first-run-gate]");
  await gate.getByRole("button", { name: "Gateway do Kiro", exact: true }).click();
  await expect(
    form.form.getByRole("link", { name: "Configurar o gateway do Kiro" }),
  ).toHaveAttribute(
    "href",
    "https://docs.getinfinitary.com/pt-br/subscriptions-and-quota/#kiro-gateway",
  );
  await form.form.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.evaluate(
    (appearance) => window.infinitary.settings.setAppearance(appearance),
    original,
  );

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Intelligence" }).click();
  const choices = page.locator('[data-connect-chips="foot"]');
  await choices.getByRole("button", preset).click();
  await expect(form.name).toHaveValue("Kiro gateway");
  await fillCustomApi(page, { name: "My Kiro", address, network: "local", key, pick: [model] });
  await expect(form.row(model).getByLabel(/^Context tokens/)).toHaveValue("200000");
  await expect(form.row(model).getByLabel(/^Output tokens/)).toHaveValue("32000");
  await expect(form.row(model).getByLabel(`Reasoning profile for ${model}`)).toHaveValue("");
  expect(await saveCustomApi(page)).toBe("saved");
  expect(gateway.requests[0]?.path).toBe("/v1/models");
  const completions = gateway.requests.filter(({ path }) => path === "/v1/chat/completions");
  expect(completions.map(({ body }) => body)).toContainEqual(
    expect.objectContaining({
      model,
      stream: true,
      messages: expect.arrayContaining([
        { role: "tool", tool_call_id: "check_call", content: "FIRSTMATE_CUSTOM_API_OK" },
      ]),
    }),
  );
  expect(gateway.requests.every((request) => request.key === key)).toBe(true);
  const saved = await page.evaluate(() => window.infinitary.accounts.custom.list());
  expect(saved).toMatchObject([
    {
      label: "My Kiro",
      baseUrl: address,
      enabled: true,
      models: [{ id: model, checked: true, reasoningChoice: "own" }],
    },
  ]);
  const accountId = saved[0]?.accountId;
  if (!accountId) throw new Error("Missing saved Kiro account");
  await customApiBlock(page, accountId).edit.click();
  await expect(form.name).toHaveValue("My Kiro");
  await expect(form.address).toHaveValue(address);
  await cancel.click();

  await choices.getByRole("button", { name: "Custom API", exact: true }).click();
  await expect(form.name).toHaveValue("");
  await expect(form.address).toHaveValue("");
  await expect(form.key).toHaveValue("");
  await expect(guide).toHaveCount(0);
  await cancel.click();
  await choices.getByRole("button", { name: /Amazon Bedrock/ }).click();
  await expect(page.getByRole("button", { name: BEDROCK_SIGN_IN.key, exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: BEDROCK_SIGN_IN.profile, exact: true }),
  ).toBeVisible();
});
