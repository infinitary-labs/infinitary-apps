import { expect, test } from "@playwright/test";
import { launchApp } from "./launch";
import { MOCK_FM_DONE_TEXT } from "./mockProvider";
import { lastTurnWords, SALUTE_PROMPT_MARKER } from "./scenarios/lastTurnWords";

// Intent: the captain approved a plain Ask a question screen (docs/ask.md): one
// field, one button, the answer under them. It reaches the first mate through
// the ordinary message, so the mock provider answers it; no account is used.
test("the Ask a question screen sends one question and shows its answer", async () => {
  const QUESTION = `${SALUTE_PROMPT_MARKER}, what is the plan?`;
  const launched = await launchApp({ withMockProvider: true, scenarios: [lastTurnWords] });
  const { page } = launched;
  try {
    await page.getByRole("button", { name: "Ask a question", exact: true }).click();
    const screen = page.locator("[data-ask-screen]");
    await expect(screen).toBeVisible();
    const field = page.getByRole("textbox", { name: "Your question" });
    await expect(field).toBeFocused();
    const send = page.locator("[data-ask-send]");
    await expect(send).toBeDisabled();

    await field.fill(QUESTION);
    await send.click();
    await expect(page.locator("[data-ask-reply]")).toHaveText(MOCK_FM_DONE_TEXT);
    await expect(page.locator("[data-ask-asked]")).toHaveText(QUESTION);

    // Back, and Escape, leave for home.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(screen).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

test("Escape leaves the Ask a question screen", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { page } = launched;
  try {
    await page.getByRole("button", { name: "Ask a question", exact: true }).click();
    await expect(page.locator("[data-ask-screen]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-ask-screen]")).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
