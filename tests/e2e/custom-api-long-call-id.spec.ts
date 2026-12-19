import { expect, test } from "@playwright/test";
import { customApiForm, fillCustomApi, saveCustomApi } from "./customApi";
import { startCustomApiFixture } from "./customApiFixture";
import { chooseWhereFirstMateLives } from "./firstLaunch";
import { type LaunchedApp, launchApp } from "./launch";
import { ANSWER_PROMPT_MARKER, MOCK_ANSWER_TITLE, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";

// Issue #665: a gateway that gives each tool call a plain id of about 2,100
// characters (no `|` or `__thought__` form) was refused as incompatible.
const LENGTH = 2122;

let launched: LaunchedApp | undefined;
let api: Awaited<ReturnType<typeof startCustomApiFixture>> | undefined;
let model: Awaited<ReturnType<typeof startMockProvider>> | undefined;
test.afterEach(async () => {
  await launched?.close();
  await api?.close();
  await model?.close();
  launched = undefined;
  api = undefined;
  model = undefined;
});

test("a connection whose gateway gives tool calls plain ids of 2,122 characters passes its check and runs a turn that replays the id", async () => {
  test.setTimeout(150_000);
  model = await startMockProvider();
  api = await startCustomApiFixture(model.port, undefined, undefined, undefined, true, LENGTH);
  launched = await launchApp({
    reuseMockProvider: model,
    modelsJson: () => JSON.stringify({ providers: {} }),
  });
  const page = launched.page;
  await chooseWhereFirstMateLives(page, "here");
  await page.locator("[data-first-run-gate] [data-connect-custom-api]").click();
  await fillCustomApi(page, {
    name: "Long id gateway",
    address: api.baseUrl,
    network: "local",
    models: [{ id: "operator-model", context: 200000, output: 4096 }],
  });
  await customApiForm(page)
    .row("operator-model")
    .getByLabel("Reasoning profile for operator-model")
    .selectOption("");
  expect(await saveCustomApi(page)).toBe("saved");

  const replayed = (body: Record<string, unknown>) => {
    const messages = (body.messages ?? []) as {
      role: string;
      tool_call_id?: string;
      tool_calls?: { id: string }[];
    }[];
    return messages
      .filter((message) => message.role === "tool")
      .map((message) => message.tool_call_id);
  };
  // The connection check's own tool round trip.
  const checkReplays = api.requests.flatMap(({ body }) => replayed(body));
  expect(checkReplays.length).toBeGreaterThan(0);
  expect(checkReplays.every((id) => id?.length === LENGTH)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("long-id-saved.png") });

  await customApiForm(page)
    .choose.getByRole("button", { name: /operator-model/ })
    .click();
  const input = promptInput(page);
  await expect(input).toBeEnabled();
  const before = api.requests.length;
  await input.fill(`please ${ANSWER_PROMPT_MARKER}: show a synthetic long id card`);
  await input.press("Enter");
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.infinitary.cards.list())).some(
          (card) => card.title === MOCK_ANSWER_TITLE,
        ),
      { timeout: 60000 },
    )
    .toBe(true);
  // The card is listed while the reply's tool call runs, before the follow-up
  // request that carries its result reaches the gateway.
  await expect
    .poll(() => api?.requests.slice(before).flatMap(({ body }) => replayed(body)).length ?? 0, {
      timeout: 60000,
    })
    .toBeGreaterThan(0);
  const turnReplays = api.requests.slice(before).flatMap(({ body }) => replayed(body));
  expect(turnReplays.every((id) => id?.length === LENGTH)).toBe(true);
});
