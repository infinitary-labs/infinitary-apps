import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { KnowledgeService } from "../../src/core/knowledge/knowledgeService";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import * as panelWords from "../../src/panels/knowledge/messages.generated";
import * as m from "../../src/shared/i18n/messages.generated";
import { CONFIRMED } from "../helpers/confirmedDirections";
import { scratchDir } from "../helpers/scratchDirs";
import type { ScriptedArgs, ScriptedCall } from "../helpers/scriptedCalls";
import { waitForFirstmateIdle } from "./crew";
import { cardBody } from "./frames";
import { focusInBrowser, inspector, OPEN_KNOWLEDGE, row, section, tab } from "./knowledgeBrowser";
import { HARBOR, seedKnowledge } from "./knowledgeSeed";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { served } from "./providerRequest";
import { activityFrame } from "./rails";
import { expectNoCard, showCard, shownEntry } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

const DOCS = {
  id: "docs-merge",
  first: "Merge documentation fixes on your own once checks pass.",
  widened: "Merge documentation and test fixes on your own once checks pass.",
} as const;
const CHECKS = { id: "nightly-checks", text: "Run the nightly checks without asking me." } as const;
const CARDS = { id: "short-cards", text: "Keep cards to one screen." } as const;

type DirectionChange = Extract<ScriptedArgs<"app_change">, { action: "direction" }>["value"];

/** Runs one first mate turn that makes these direction changes, each citing the captain's message. */
async function changeDirections(
  app: LaunchedApp,
  words: string,
  changes: DirectionChange[],
): Promise<void> {
  if (!app.mockProvider) throw new Error("This journey needs its scripted provider");
  const calls: ScriptedCall[] = changes.map((value) => ({
    name: "app_change",
    args: { action: "direction", value: { ...value, from: "turn" }, evidence: words },
  }));
  const turn = app.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    [...calls, { name: "emit_card", args: { title: words, body: "<p>Noted.</p>" } }],
  );
  await askFirstmate(app.page, words);
  await expect.poll(() => turn.outcome().state).toBe("closed");
  await waitForFirstmateIdle(app.page);
}

const direction = async (page: Page, id: string) => {
  const read = await page.evaluate(
    (id) => window.infinitary.plugins.read("knowledge.direction", { id }),
    id,
  );
  return read.state === "ready" ? read.direction : undefined;
};

const press = (page: Page, label: string) =>
  pressKey(shownEntry(page).getByRole("button", { name: label, exact: true }), "Enter");

const activity = (page: Page, line: string) =>
  expect(activityFrame(page).locator("[data-feed-row]").getByText(line).first()).toBeVisible();

/**
 * The captain's answers to the plan for standing directions: "Only your click
 * on a card showing its exact words" makes one their yes, and "Changes to a
 * direction you confirmed: its words, reach or end" wait for a click.
 */
test("a standing direction is confirmed, changed and retired only by the captain's press, from the keyboard", async () => {
  const userDataDir = scratchDir("infinitary-direction-cards-");
  await seedKnowledge(userDataDir);
  const knowledge = new KnowledgeService({
    dir: join(userDataDir, "knowledge"),
    projects: {
      list: () => [{ ...HARBOR, path: userDataDir }],
      get: (id) => (id === HARBOR.id ? { ...HARBOR, path: userDataDir } : undefined),
    },
  });
  try {
    knowledge.directions.change(
      { op: "add", id: DOCS.id, scope: HARBOR.id, text: DOCS.first, reason: "Kept on a card." },
      CONFIRMED,
    );
  } finally {
    knowledge.close();
  }
  const app = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = app;
  try {
    await waitForFirstmateIdle(page);

    await test.step("two rules from one message share a card, none ticked, and only the ticked one becomes a yes", async () => {
      await changeDirections(app, "Two rules for Harbor.", [
        { op: "add", id: CHECKS.id, scope: HARBOR.id, text: CHECKS.text },
        { op: "add", id: CARDS.id, scope: HARBOR.id, text: CARDS.text },
      ]);
      for (const { id } of [CHECKS, CARDS])
        expect(await direction(page, id)).toMatchObject({ waiting: { kind: "confirm" } });
      const title = m.knowledgeDirectionCardConfirmTitleMany();
      await showCard(page, title);
      const ticks = cardBody(page, title).getByRole("checkbox");
      await expect(ticks).toHaveCount(2);
      for (const rule of [CHECKS, CARDS])
        await expect(ticks.and(cardBody(page, title).getByLabel(rule.text))).not.toBeChecked();
      const checks = cardBody(page, title).getByLabel(CHECKS.text);
      await pressKey(checks, "Space");
      await expect(checks).toBeChecked();
      await press(page, m.knowledgeDirectionCardConfirmYesMany());
      await expect
        .poll(async () => (await direction(page, CHECKS.id))?.confirmed)
        .toMatchObject({ from: "card" });
      const left = await direction(page, CARDS.id);
      expect(left?.confirmed).toBeUndefined();
      expect(left?.waiting).toBeUndefined();
      await activity(page, m.knowledgeDirectionConfirmed({ text: CHECKS.text }));
    });

    await test.step("a rule left as guidance is not asked about again for the same words", async () => {
      await changeDirections(app, "Same rule about cards.", [
        { op: "revise", id: `d:${CARDS.id}`, text: CARDS.text },
      ]);
      const left = await direction(page, CARDS.id);
      expect(left?.confirmed).toBeUndefined();
      expect(left?.waiting).toBeUndefined();
      await expectNoCard(page, m.knowledgeDirectionCardConfirmTitle());
    });

    const title = m.knowledgeDirectionCardChangeTitle();
    await test.step("new words wait beside the old ones, and Keep as it is leaves the old ones in force", async () => {
      await changeDirections(app, "Widen the documentation rule.", [
        { op: "revise", id: `d:${DOCS.id}`, text: DOCS.widened },
      ]);
      expect(await direction(page, DOCS.id)).toMatchObject({
        text: DOCS.first,
        revision: 1,
        waiting: { kind: "change", text: DOCS.widened },
      });
      await activity(
        page,
        m.knowledgeDirectionAskedChange({ from: DOCS.first, text: DOCS.widened }),
      );
      await showCard(page, title);
      await expect(cardBody(page, title).locator("[data-inf-before]")).toHaveText(DOCS.first);
      await expect(cardBody(page, title).locator("[data-inf-after]")).toHaveText(DOCS.widened);
      await press(page, m.knowledgeDirectionCardKeep());
      await expect.poll(async () => (await direction(page, DOCS.id))?.waiting ?? null).toBeNull();
      expect(await direction(page, DOCS.id)).toMatchObject({
        text: DOCS.first,
        revision: 1,
        confirmed: { from: "card" },
      });
    });

    await test.step("Change it saves exactly the new words, and Knowledge shows both", async () => {
      await changeDirections(app, "Widen it to tests after all.", [
        { op: "revise", id: `d:${DOCS.id}`, text: DOCS.widened },
      ]);
      await showCard(page, title);
      await press(page, m.knowledgeDirectionCardChangeYes());
      await expect
        .poll(() => direction(page, DOCS.id))
        .toMatchObject({
          text: DOCS.widened,
          revision: 2,
          confirmed: { from: "card" },
        });
      await activity(
        page,
        m.knowledgeDirectionChangedYes({ from: DOCS.first, text: DOCS.widened }),
      );
      await runFromSearch(app.app, page, OPEN_KNOWLEDGE);
      // The graph takes the keyboard a frame after it draws, back from a key pressed before that.
      await expect.poll(() => focusInBrowser(page)).toBe("graph");
      await pressKey(tab(page, "directions"), "Enter");
      await pressKey(row(page, DOCS.id), "Enter");
      // The opened direction takes the keyboard on its section, or on Back where the card is narrow.
      await expect
        .poll(() =>
          inspector(page).evaluate((root) => root.contains(root.ownerDocument.activeElement)),
        )
        .toBe(true);
      await expect(
        inspector(page).locator(
          "[data-knowledge-section-body] [data-knowledge-direction-confirmed]",
        ),
      ).toHaveText(panelWords.knowledgePanelConfirmedCard({ title }));
      await pressKey(section(page, "history"), "Enter");
      const revised = inspector(page).locator('[data-knowledge-direction-revision="2"]');
      await expect(revised.locator('[data-knowledge-direction-words="old"]')).toHaveText(
        DOCS.first,
      );
      await expect(revised.locator('[data-knowledge-direction-words="new"]')).toHaveText(
        DOCS.widened,
      );
    });

    await test.step("a retirement waits too, and Retire it ends the direction", async () => {
      await changeDirections(app, "Drop the documentation rule.", [
        { op: "retire", id: `d:${DOCS.id}` },
      ]);
      expect(await direction(page, DOCS.id)).toMatchObject({
        text: DOCS.widened,
        waiting: { kind: "retire" },
      });
      await showCard(page, m.knowledgeDirectionCardRetireTitle());
      await press(page, m.knowledgeDirectionCardRetireYes());
      await activity(page, m.knowledgeDirectionRetiredYes({ text: DOCS.widened }));
      const listed = await page.evaluate(
        (scope) => window.infinitary.plugins.read("knowledge.directions", { scope }),
        HARBOR.id,
      );
      expect(listed.state === "ready" && listed.rows.map((each) => each.id).sort()).toEqual([
        CHECKS.id,
        CARDS.id,
      ]);
    });
  } finally {
    await app.close();
  }
});
