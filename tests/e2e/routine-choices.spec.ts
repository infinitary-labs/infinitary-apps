import { expect, test } from "@playwright/test";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { readSavedData } from "./savedData";
import {
  QUESTION_CARD_TITLE,
  ROUTINE_ASK,
  ROUTINE_CARD_TITLE,
  ROUTINE_RECOMMENDED,
  routineChoices,
} from "./scenarios/routineChoices";
import { showCard, shownCard } from "./stack";

for (const mode of ["ask", "show", "silent"] as const) {
  test(`routine recommendations with the ${mode} preference`, async () => {
    const { page, mockProvider, userDataDir, close } = await launchApp({
      withMockProvider: true,
      scenarios: [routineChoices],
    });
    try {
      expect(await page.evaluate(() => window.infinitary.settings.getRoutineChoices())).toBe("ask");
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "General", exact: true }).click();
      const picker = page.getByRole("combobox", { name: "Routine choices" });
      await expect(picker).toHaveValue("ask");
      if (mode !== "ask") {
        await picker.selectOption(mode);
        await expect
          .poll(() => page.evaluate(() => window.infinitary.settings.getRoutineChoices()))
          .toBe(mode);
      }
      await page.keyboard.press("Escape");
      const prompt = page.getByRole("textbox", { name: "Task prompt" });
      await prompt.fill(`${SPAWN_PROMPT_MARKER} ${ROUTINE_ASK}`);
      await prompt.press("Enter");
      const stage = () => page.evaluate(() => window.infinitary.cards.list());
      await expect
        .poll(async () => (await stage()).some((card) => card.title === QUESTION_CARD_TITLE), {
          timeout: 30000,
        })
        .toBe(true);
      if (mode === "ask") {
        expect((await stage()).find((card) => card.title === ROUTINE_CARD_TITLE)?.actions).toEqual(
          expect.arrayContaining([expect.objectContaining(ROUTINE_RECOMMENDED)]),
        );
        return;
      }
      await expect
        .poll(
          () =>
            mockProvider
              ?.requestBodies()
              .some((body) => body.includes("under the routine-choice preference")),
          { timeout: 15000 },
        )
        .toBe(true);
      const resolution = readSavedData(userDataDir, (db) =>
        db
          .prepare(
            `SELECT o.actor, o.source, json_extract(o.payload_json, '$.actionId') AS choice FROM card_observations o JOIN cards c ON c.id = o.card_id WHERE c.title = ? AND o.kind = 'action' AND o.source = 'host'`,
          )
          .get(ROUTINE_CARD_TITLE),
      );
      expect(resolution).toMatchObject({
        actor: "firstmate",
        source: "host",
        choice: ROUTINE_RECOMMENDED.id,
      });
      const record = (await stage()).find((card) => card.title === ROUTINE_CARD_TITLE);
      if (mode === "silent") {
        expect(record).toBeUndefined();
        return;
      }
      expect(record?.body).toContain(`Your first mate chose ${ROUTINE_RECOMMENDED.label}`);
      expect(record?.actions).toEqual([]);
      await showCard(page, ROUTINE_CARD_TITLE);
      await shownCard(page, ROUTINE_CARD_TITLE)
        .getByRole("button", { name: "Continue", exact: true })
        .click();
      await expect
        .poll(async () => (await stage()).some((card) => card.title === ROUTINE_CARD_TITLE))
        .toBe(false);
    } finally {
      await close();
    }
  });
}
