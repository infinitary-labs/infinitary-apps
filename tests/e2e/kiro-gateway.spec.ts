import { expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { BEDROCK_PROVIDER_ID, BEDROCK_SIGN_IN } from "@shared/providers";
import { customApiBlock, customApiForm, fillCustomApi, saveCustomApi } from "./customApi";
import { startCustomApiFixture } from "./customApiFixture";
import { chooseWhereFirstMateLives } from "./firstLaunch";
import { type LaunchedApp, launchApp } from "./launch";
import { MOCK_COMPLETION_TEXT } from "./mockProvider";
import {
  alwaysUseSwitch,
  closeModelPanel,
  levelLane,
  openModelPanel,
  openModelsBoard,
  setLevelInPanel,
} from "./modelsBoard";
import { heroShot } from "./pictures";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import { BEDROCK_KEY, BEDROCK_MODEL, startBedrockStandIn } from "./scenarios/bedrock";
import { pressKey } from "./windowKeys";

let launched: LaunchedApp | undefined;
let gateway: Awaited<ReturnType<typeof startCustomApiFixture>> | undefined;
let bedrock: Awaited<ReturnType<typeof startBedrockStandIn>> | undefined;
test.afterEach(async () => {
  await launched?.close();
  await gateway?.close();
  await bedrock?.close();
});

test("a Bedrock first mate dispatches to a separately checked Kiro gateway", async () => {
  const model = "kiro-test-model";
  const key = "synthetic-kiro-gateway-key";
  const dispatch = {
    words: "Ask the configured crew to review this fixture.",
    title: "Kiro gateway fixture review",
  };
  bedrock = await startBedrockStandIn(dispatch);
  launched = await launchApp({
    withMockProvider: true,
    modelsJson: () => JSON.stringify({ providers: {} }),
    env: { INFINITARY_BEDROCK_TEST_URL: bedrock.url },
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
  const kiro = saved[0];
  if (!kiro?.accountId) throw new Error("Missing saved Kiro account");
  const accounts = await page.evaluate(() => window.infinitary.accounts.list());
  const kiroAccount = accounts.find(({ id }) => id === kiro.accountId);
  if (!kiroAccount) throw new Error("Missing Kiro provider for the saved account");
  await customApiBlock(page, kiroAccount.id).edit.click();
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
  await pressKey(page.getByRole("button", { name: BEDROCK_SIGN_IN.key, exact: true }), "Enter");
  const region = page.getByPlaceholder(BEDROCK_SIGN_IN.regionExample);
  await region.fill(BEDROCK_SIGN_IN.regionExample);
  await pressKey(region, "Enter");
  await pressKey(
    page.getByRole("button", { name: m.bedrockSignInStraightToAws(), exact: true }),
    "Enter",
  );
  const bedrockKey = page.getByPlaceholder(BEDROCK_SIGN_IN.key);
  await bedrockKey.fill(BEDROCK_KEY);
  await pressKey(bedrockKey, "Enter");
  const bedrockOffering = { provider: BEDROCK_PROVIDER_ID, id: BEDROCK_MODEL };
  await expect
    .poll(() =>
      bedrock?.calls.some((call) => call.model === BEDROCK_MODEL && call.check && call.signed),
    )
    .toBe(true);
  await expect
    .poll(() => page.evaluate(() => window.infinitary.settings.getFirstmateModel()))
    .toEqual(bedrockOffering);

  const models = await openModelsBoard(page);
  const panel = await openModelPanel(page, levelLane(models, "off"), model);
  await setLevelInPanel(panel, model, "medium", true);
  await alwaysUseSwitch(panel, model).click();
  await expect(alwaysUseSwitch(panel, model)).toHaveAttribute("aria-checked", "true");
  await closeModelPanel(models);
  await page.keyboard.press("Escape");

  const input = promptInput(page);
  await expect(input).toBeEnabled();
  const firstBedrockRequest = bedrock.calls.length;
  const firstGatewayRequest = gateway.requests.length;
  await input.fill(dispatch.words);
  await pressKey(input, "Enter");
  const readTask = async () => {
    const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
    const task = tasks.find(({ title }) => title === dispatch.title);
    if (!task) return null;
    const { outcome } = await page.evaluate((id) => window.infinitary.tasks.detail(id), task.id);
    return { model: task.model, outcome };
  };
  await expect
    .poll(readTask, { timeout: 30_000 })
    .toEqual({ model: `${kiroAccount.providerId}/${model}`, outcome: MOCK_COMPLETION_TEXT });
  const bedrockWork = bedrock.inferenceResponses.filter(
    ({ request }) => request > firstBedrockRequest,
  );
  expect(bedrockWork).toContainEqual(
    expect.objectContaining({ role: "firstmate", tool: "spawn_crewmate" }),
  );
  expect(bedrockWork.some(({ role }) => role === "crew")).toBe(false);
  expect(bedrock.calls.slice(firstBedrockRequest).every((call) => call.signed)).toBe(true);
  const gatewayWork = gateway.requests.slice(firstGatewayRequest);
  const routedWork = gatewayWork.filter(({ body }) =>
    providerMessages(JSON.stringify(body)).some(
      ({ role, text }) => role === "user" && text.includes(dispatch.words),
    ),
  );
  expect(routedWork).toContainEqual(
    expect.objectContaining({
      path: "/v1/chat/completions",
      key,
      body: expect.objectContaining({ model, stream: true }),
    }),
  );
  expect(gatewayWork.every((request) => request.key === key)).toBe(true);
  const task = await readTask();
  await test.info().attach("kiro-loopback-observations", {
    contentType: "application/json",
    body: JSON.stringify(
      {
        account: {
          label: kiro.label,
          models: kiro.models.map(({ id, checked }) => ({ id, checked })),
        },
        firstmate: bedrockWork.map(({ role, model, tool }) => ({ role, model, tool })),
        crew: routedWork.map(({ path, body }) => ({
          path,
          model: body.model,
          stream: body.stream,
        })),
        task: {
          model: task?.model?.replace(`${kiroAccount.providerId}/`, "custom-api/"),
          outcome: task?.outcome,
        },
      },
      null,
      2,
    ),
  });
});
