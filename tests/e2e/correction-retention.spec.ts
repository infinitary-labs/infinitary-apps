import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CORRECTION_OFFER_WORDS } from "@shared/correctionWords";
import {
  DECISION_APPROVAL_VERSION,
  DECISION_FIRST_APPROVAL_VERSION,
  decisionUse,
} from "@shared/decisionUses";
import { hostEnv } from "../../src/core/hostEnv";
import { KnowledgeService } from "../../src/core/knowledge/knowledgeService";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { DECISION_USES_WORDS, MODELS_WORDS } from "../../src/renderer/src/settings/modelsWords";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { cardBody } from "./frames";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { openModelsBoard } from "./modelsBoard";
import { seedProject } from "./projectSeed";
import { readKnowledgeData } from "./savedData";
import {
  CORRECTION_CAPTION,
  CORRECTION_CHANGE,
  CORRECTION_CHANGED,
  CORRECTION_CLOSE_OFFER,
  CORRECTION_CREW,
  CORRECTION_EXPLICIT,
  CORRECTION_FRAME_PROBE,
  CORRECTION_FRESH_REPLY,
  CORRECTION_PROJECT,
  CORRECTION_RESAVE,
  CORRECTION_RETIRE,
  CORRECTION_REVISED,
  CORRECTION_REWORD,
  CORRECTION_RULE,
  CORRECTION_WRITTEN,
  type CorrectionRetentionSeen,
  correctionRetention,
} from "./scenarios/correctionRetention";
import { cardReply, putAwayAndRestore, showCard, shownEntry } from "./stack";
import { pressKey } from "./windowKeys";

/** Intent: the accepted separate, project-only retention offer uses ordinary
 * keyboard/card behavior, exact saved data and restart recovery. The named
 * stand-in proves plumbing, never recognition or real model obedience. */
function seed(replyChecks: boolean): string {
  const dir = scratchDir("correction-retention-");
  const folder = join(dir, "harbor");
  const other = join(dir, "orchard");
  for (const project of [folder, other]) {
    mkdirSync(project, { recursive: true });
    const env = hostEnv();
    for (const key of [
      "GIT_AUTHOR_NAME",
      "GIT_AUTHOR_EMAIL",
      "GIT_COMMITTER_NAME",
      "GIT_COMMITTER_EMAIL",
    ])
      delete env[key];
    const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args], { env });
    git("init", "--initial-branch=main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@localhost");
    writeFileSync(join(project, "README.md"), "# Test project\n");
    git("add", "README.md");
    git("commit", "-m", "init");
  }
  const db = openDatabase(dir);
  try {
    seedProject(db, { ...CORRECTION_PROJECT, path: folder, setupKind: "adopt", runsOn: null });
    seedProject(db, {
      id: "repo-correction-orchard",
      name: "Orchard",
      key: "ORC",
      path: other,
      setupKind: "adopt",
      runsOn: null,
    });
    // Reply checks start on; a person may have switched them off.
    if (!replyChecks) new SettingsStore(db).setDecisionUses({ "reply-checks": { on: false } });
  } finally {
    db.close();
  }
  return dir;
}
function directions(dir: string): { id: string; scope: string; text: string; revision: number }[] {
  return readKnowledgeData(dir, (db) =>
    db.prepare("SELECT id, scope, text, revision FROM directions").all(),
  ) as { id: string; scope: string; text: string; revision: number }[];
}
const seen = (): CorrectionRetentionSeen => ({ questions: [], saved: [], crew: [], approvals: [] });
async function offerCard(page: Page): Promise<string | undefined> {
  return page.evaluate(
    async (title) =>
      (await window.infinitary.cards.list()).find((card) => card.title === title)?.id,
    CORRECTION_OFFER_WORDS.title,
  );
}
async function open(dir: string, readings: CorrectionRetentionSeen): Promise<LaunchedApp> {
  return launchApp({
    userDataDir: dir,
    withMockProvider: true,
    env: { ...SHORT_TICK, INFINITARY_INBOX_GRACE_MS: "2000" },
    scenarios: [correctionRetention(readings)],
  });
}

test("a wording reply and restart keep one exact project direction through the keyboard", async () => {
  test.setTimeout(180_000);
  const dir = seed(true);
  const readings = seen();
  let running = await open(dir, readings);
  try {
    await askFirstmate(running.page, CORRECTION_CAPTION);
    await showCard(running.page, CORRECTION_OFFER_WORDS.title);
    await expect(
      cardBody(running.page, CORRECTION_OFFER_WORDS.title).getByText(CORRECTION_RULE, {
        exact: true,
      }),
    ).toBeVisible();
    expect(directions(dir)).toEqual([]);
    const original = await offerCard(running.page);
    if (!original) throw new Error("The correction offer is missing.");
    const reply = cardReply(running.page);
    await reply.field.fill(CORRECTION_REWORD);
    await pressKey(reply.send, "Enter");
    await expect(
      cardBody(running.page, CORRECTION_OFFER_WORDS.title).getByText(CORRECTION_REVISED, {
        exact: true,
      }),
    ).toBeVisible();
    expect(directions(dir)).toEqual([]);
    await running.close();
    running = await open(dir, readings);
    await showCard(running.page, CORRECTION_OFFER_WORDS.title);
    const restored = await running.page.evaluate(
      async (title) =>
        (await window.infinitary.cards.list()).find((card) => card.title === title)?.id,
      CORRECTION_OFFER_WORDS.title,
    );
    expect(restored).toBe(original);
    readings.holdSelected = true;
    await pressKey(
      shownEntry(running.page).getByRole("button", {
        name: CORRECTION_OFFER_WORDS.keep,
        exact: true,
      }),
      "Enter",
    );
    await expect.poll(() => readings.heldSelected ?? 0).toBeGreaterThan(0);
    expect(directions(dir)).toEqual([]);
    await running.close();
    readings.holdSelected = false;
    running = await open(dir, readings);
    await expect
      .poll(() => directions(dir).map(({ scope, text }) => ({ scope, text })), { timeout: 30_000 })
      .toEqual([{ scope: CORRECTION_PROJECT.id, text: CORRECTION_REVISED }]);
    await expect.poll(() => readings.saved.length).toBeGreaterThan(0);
    const stored = directions(dir);
    const savedId = stored[0]?.id;
    if (!savedId) throw new Error("The saved direction is missing.");
    const savedDirection = () =>
      running.page.evaluate(
        (id) => window.infinitary.plugins.read("knowledge.direction", { id }),
        savedId,
      );
    expect(await savedDirection()).toMatchObject({
      state: "ready",
      direction: { heard: { from: "card", card: original }, text: CORRECTION_REVISED },
    });
    await running.close();
    running = await open(dir, readings);
    expect(directions(dir)).toEqual(stored);
    expect(await savedDirection()).toMatchObject({
      state: "ready",
      direction: { heard: { from: "card", card: original }, text: CORRECTION_REVISED },
    });
    await askFirstmate(running.page, CORRECTION_RESAVE);
    await expect.poll(() => directions(dir)[0]?.revision).toBe((stored[0]?.revision ?? 0) + 1);
    await running.close();
    running = await open(dir, readings);
    expect(await savedDirection()).toMatchObject({
      state: "ready",
      direction: { heard: { from: "card", card: original }, text: CORRECTION_REVISED },
    });
    await askFirstmate(running.page, `${SPAWN_PROMPT_MARKER} Harbor ${CORRECTION_CREW}`);
    await expect
      .poll(() => readings.approvals.length, { timeout: 45_000 })
      .toBeGreaterThanOrEqual(1);
    await askFirstmate(running.page, `${SPAWN_PROMPT_MARKER} Orchard ${CORRECTION_CREW}`);
    await expect
      .poll(() => readings.approvals.length, { timeout: 45_000 })
      .toBeGreaterThanOrEqual(2);
    const harbor = readings.crew.find((body) => body.includes(`Harbor ${CORRECTION_CREW}`));
    const orchard = readings.crew.find((body) => body.includes(`Orchard ${CORRECTION_CREW}`));
    expect(harbor).toContain(CORRECTION_REVISED);
    expect(harbor).toContain(original);
    expect(orchard).not.toContain(CORRECTION_REVISED);
    expect(orchard).not.toContain(original);
    expect(readings.approvals.find((row) => row.project === "Harbor")?.result).toContain(
      "approved from the captain's direction",
    );
    expect(readings.approvals.find((row) => row.project === "Orchard")?.result).toContain(
      "No current consent",
    );
    const approvalRecords = await running.page.evaluate(async (marker) => {
      const board = await window.infinitary.tasks.board();
      const rows = board.tasks.filter((task) => task.title.includes(marker));
      return Promise.all(
        rows.map(async (task) => ({
          title: task.title,
          detail: await window.infinitary.tasks.detail(task.id),
        })),
      );
    }, CORRECTION_CREW);
    expect(
      JSON.stringify(approvalRecords.find((row) => row.title.startsWith("Harbor"))?.detail),
    ).toContain("local-review-approval");
    expect(
      JSON.stringify(approvalRecords.find((row) => row.title.startsWith("Orchard"))?.detail),
    ).not.toContain("local-review-approval");
    await askFirstmate(running.page, CORRECTION_CHANGE);
    await expect.poll(() => directions(dir)[0]?.revision).toBe((stored[0]?.revision ?? 0) + 2);
    const changed = await savedDirection();
    expect(changed).toMatchObject({ state: "ready", direction: { text: CORRECTION_CHANGED } });
    if (changed.state !== "ready") throw new Error("The changed direction is missing.");
    expect(changed.direction.heard).toBeUndefined();
    await askFirstmate(running.page, `${SPAWN_PROMPT_MARKER} Harbor ${CORRECTION_CREW}`);
    await expect
      .poll(() => readings.approvals.length, { timeout: 45_000 })
      .toBeGreaterThanOrEqual(3);
    expect(readings.approvals.at(-1)?.result).toContain("No current consent");
    await askFirstmate(running.page, CORRECTION_RETIRE);
    await expect.poll(() => directions(dir)[0]?.revision).toBe((stored[0]?.revision ?? 0) + 3);
    const retired = await savedDirection();
    expect(retired).toMatchObject({ state: "ready", direction: { retired: true } });
    if (retired.state !== "ready") throw new Error("The retired direction is missing.");
    expect(retired.direction.heard).toBeUndefined();
    await askFirstmate(running.page, `${SPAWN_PROMPT_MARKER} Harbor ${CORRECTION_CREW}`);
    await expect
      .poll(() => readings.approvals.length, { timeout: 45_000 })
      .toBeGreaterThanOrEqual(4);
    expect(readings.approvals.at(-1)?.result).toContain("No current consent");
  } finally {
    await running.close();
  }
});

test("a written Keep saves the displayed instruction with its checked card source", async () => {
  const dir = seed(true);
  const readings = seen();
  const running = await open(dir, readings);
  try {
    await askFirstmate(running.page, CORRECTION_CAPTION);
    await showCard(running.page, CORRECTION_OFFER_WORDS.title);
    const offer = await offerCard(running.page);
    if (!offer) throw new Error("The correction offer is missing.");
    const reply = cardReply(running.page);
    await reply.field.fill(CORRECTION_WRITTEN);
    await pressKey(reply.send, "Enter");
    await expect.poll(() => readings.saved.length, { timeout: 30_000 }).toBeGreaterThan(0);
    const saved = directions(dir)[0];
    if (!saved) throw new Error("The saved instruction is missing.");
    expect(saved.text).toBe(CORRECTION_RULE);
    expect(
      await running.page.evaluate(
        (id) => window.infinitary.plugins.read("knowledge.direction", { id }),
        saved.id,
      ),
    ).toMatchObject({
      state: "ready",
      direction: { text: CORRECTION_RULE, heard: { from: "card", card: offer } },
    });
  } finally {
    await running.close();
  }
});

test("a pending legacy exact save is re-saved without rewriting its history", async () => {
  test.setTimeout(180_000);
  const dir = seed(true);
  const readings = seen();
  let running = await open(dir, readings);
  try {
    await askFirstmate(running.page, CORRECTION_CAPTION);
    await showCard(running.page, CORRECTION_OFFER_WORDS.title);
    const card = await offerCard(running.page);
    const offer = readings.offer;
    if (!card || !offer) throw new Error("The correction offer is missing.");
    readings.holdSelected = true;
    await pressKey(
      running.page.getByRole("button", { name: CORRECTION_OFFER_WORDS.keep, exact: true }),
      "Enter",
    );
    await expect.poll(() => readings.heldSelected ?? 0).toBeGreaterThan(0);
    await running.close();
    const project = { ...CORRECTION_PROJECT, path: join(dir, "harbor") };
    const knowledge = new KnowledgeService({
      dir: join(dir, "knowledge"),
      projects: { get: (id) => (id === project.id ? project : undefined), list: () => [project] },
    });
    try {
      knowledge.directions.change({
        op: "add",
        id: offer.id,
        scope: offer.scope,
        text: offer.text,
        reason: "The legacy save completed without a source.",
      });
    } finally {
      knowledge.close();
    }
    readings.holdSelected = false;
    running = await open(dir, readings);
    await expect.poll(() => directions(dir)[0]?.revision, { timeout: 30_000 }).toBe(2);
    const saved = directions(dir)[0];
    if (!saved) throw new Error("The recovered instruction is missing.");
    const read = await running.page.evaluate(
      (id) => window.infinitary.plugins.read("knowledge.direction", { id }),
      saved.id,
    );
    expect(read).toMatchObject({
      state: "ready",
      direction: {
        text: CORRECTION_RULE,
        heard: { from: "card", card },
        history: [{ revision: 2, heard: { from: "card", card } }, { revision: 1 }],
      },
    });
    if (read.state !== "ready") throw new Error("The recovered instruction is unavailable.");
    expect(read.direction.history[1]?.heard).toBeUndefined();
  } finally {
    await running.close();
  }
});

test("a card script cannot confirm a project instruction", async () => {
  const dir = seed(true);
  const readings = seen();
  const running = await open(dir, readings);
  try {
    await askFirstmate(running.page, CORRECTION_CAPTION);
    await showCard(running.page, CORRECTION_OFFER_WORDS.title);
    await cardBody(running.page, CORRECTION_OFFER_WORDS.title)
      .locator("body")
      .evaluate(() => {
        void (
          window as unknown as { inf: { action: (id: string) => Promise<unknown> } }
        ).inf.action("keep-project");
      });
    await askFirstmate(running.page, CORRECTION_FRAME_PROBE);
    await expect.poll(() => readings.frameProbe).toBeTruthy();
    expect(readings.frameProbe).toContain("choice-pending");
    expect(directions(dir)).toEqual([]);
  } finally {
    await running.close();
  }
});

test("aside leaves the independent offer pending and Just this time saves nothing", async () => {
  const dir = seed(true);
  const running = await open(dir, seen());
  try {
    await askFirstmate(running.page, CORRECTION_CAPTION);
    await showCard(running.page, CORRECTION_OFFER_WORDS.title);
    expect(directions(dir)).toEqual([]);
    await putAwayAndRestore(running.page, CORRECTION_OFFER_WORDS.title);
    expect(directions(dir)).toEqual([]);
    await pressKey(
      shownEntry(running.page).getByRole("button", {
        name: CORRECTION_OFFER_WORDS.decline,
        exact: true,
      }),
      "Enter",
    );
    expect(directions(dir)).toEqual([]);
    await expect
      .poll(() =>
        running.page.evaluate(
          async (title) =>
            (await window.infinitary.cards.list()).filter(
              (card) => card.title === title && !card.ended,
            ).length,
          CORRECTION_OFFER_WORDS.title,
        ),
      )
      .toBe(0);
  } finally {
    await running.close();
  }
});

test("a new reply on an ended correction card can cite its own words", async () => {
  const dir = seed(true);
  const readings = seen();
  const running = await open(dir, readings);
  try {
    await askFirstmate(running.page, CORRECTION_CAPTION);
    await showCard(running.page, CORRECTION_OFFER_WORDS.title);
    const card = await offerCard(running.page);
    if (!card) throw new Error("The correction card is missing.");
    await askFirstmate(running.page, CORRECTION_CLOSE_OFFER);
    await running.page.evaluate(({ id, text }) => window.infinitary.cards.reply(id, text), {
      id: card,
      text: CORRECTION_FRESH_REPLY,
    });
    await expect.poll(() => readings.freshReplyResult, { timeout: 30_000 }).toBeTruthy();
    expect(readings.freshReplyResult).not.toContain("Direction refused");
    expect(
      await running.page.evaluate(() =>
        window.infinitary.plugins.read("knowledge.direction", { id: "fresh-correction-reply" }),
      ),
    ).toMatchObject({
      state: "ready",
      direction: {
        text: "Ask before changing release scope.",
        heard: { from: "card", card },
      },
    });
  } finally {
    await running.close();
  }
});

test("an explicit keep request retains the existing writer while automatic reply checks are off", async () => {
  const dir = seed(false);
  const readings = seen();
  const running = await open(dir, readings);
  try {
    await askFirstmate(running.page, CORRECTION_EXPLICIT);
    await expect
      .poll(() => directions(dir).map(({ scope, text }) => ({ scope, text })))
      .toEqual([{ scope: CORRECTION_PROJECT.id, text: CORRECTION_RULE }]);
    expect(
      await running.page.evaluate(() =>
        window.infinitary.plugins.read("knowledge.direction", { id: "explicit-correction-rule" }),
      ),
    ).toMatchObject({ state: "ready", direction: { heard: { from: "turn" } } });
    const beforeUnrelatedMessage = directions(dir);
    await askFirstmate(running.page, "Summarize the current review.");
    expect(directions(dir)).toEqual(beforeUnrelatedMessage);
    expect(readings.questions).toEqual([]);
    expect(
      await running.page.evaluate(
        async (title) =>
          (await window.infinitary.cards.list()).some((card) => card.title === title),
        CORRECTION_OFFER_WORDS.title,
      ),
    ).toBe(false);
  } finally {
    await running.close();
  }
});

test("an older Jev approval asks once from the keyboard, beside the locked task classification", async () => {
  // Intent: the captain's plan - every decision model use has its own switch,
  // task classification's is locked on, reply checks turn off and on, and a
  // person who turned Jev on under the first approval screen is asked once,
  // in the consent dialog, before reply checks reach Jev.
  const dir = seed(true);
  const accountId = "reply-checks-fixture";
  seedAccountStore(dir, "openai-codex", accountId, { recursive: true, mode: 0o700 });
  seedAccountAuth(
    dir,
    "openai-codex",
    accountId,
    {
      "openai-codex": {
        type: "oauth",
        access: "stand-in-access",
        refresh: "stand-in-refresh",
        expires: Date.now() + 86_400_000,
      },
    },
    { mode: 0o600 },
  );
  seedAccountRegistry(
    dir,
    [
      {
        id: accountId,
        providerId: "openai-codex",
        label: "Standard",
        kind: "subscription_oauth",
        createdAt: Date.now(),
        enabled: true,
      },
    ],
    {},
    { mode: 0o600 },
  );
  const kind = decisionUse("kind");
  const replyChecks = decisionUse("reply-checks");
  if (!kind || !replyChecks) throw new Error("Both uses are listed");
  const readings = seen();
  const running = await open(dir, readings);
  const decisions = () => running.page.evaluate(() => window.infinitary.models.decisions());
  const switchOf = (view: Awaited<ReturnType<typeof decisions>>, id: string) =>
    view.uses?.find((use) => use.id === id)?.on;
  try {
    // Turned on the way the first approval screen did, from an older computer.
    await running.page.evaluate(async (approval) => {
      await window.infinitary.models.setDecisionKey("jev", "ts-stand-in-key-0000000000");
      await window.infinitary.models.setDecisions({
        version: 1,
        answerer: { kind: "native", id: "jev" },
        egress: { jev: { enabled: true, consentedVersion: approval } },
      });
    }, DECISION_FIRST_APPROVAL_VERSION);
    await pressKey(running.page.getByRole("button", { name: "Settings", exact: true }), "Enter");
    await pressKey(running.page.getByRole("tab", { name: "Intelligence", exact: true }), "Enter");
    const models = await openModelsBoard(running.page);
    const uses = models.getByRole("region", { name: DECISION_USES_WORDS.group, exact: true });
    const locked = uses.getByRole("switch", { name: kind.name, exact: true });
    const replies = uses.getByRole("switch", { name: replyChecks.name, exact: true });

    await pressKey(
      models.getByRole("button", { name: "Decision model actions", exact: true }),
      "Tab",
    );
    await expect(locked).toBeFocused();
    await expect(locked).toHaveAttribute("aria-checked", "true");
    await expect(locked).toHaveAttribute("aria-disabled", "true");
    await expect(locked).toHaveAccessibleDescription(DECISION_USES_WORDS.locked);
    await pressKey(locked, "Space");
    await expect(locked).toHaveAttribute("aria-checked", "true");
    expect(switchOf(await decisions(), kind.id)).toBe(true);

    await pressKey(locked, "Tab");
    await expect(replies).toBeFocused();
    await expect(replies).toHaveAttribute("aria-checked", "false");
    await expect(uses).toContainText(DECISION_USES_WORDS.needsApproval("Jev"));
    await pressKey(replies, "Space");
    const dialog = running.page.getByRole("dialog", {
      name: DECISION_USES_WORDS.allowTitle(replyChecks.name, "Jev"),
      exact: true,
    });
    await expect(dialog).toBeVisible();
    // Intent: the captain asked the screen to say what is shared, the choice and the cost.
    await expect(dialog.getByRole("term")).toHaveText([...MODELS_WORDS.decisionDisclosureLabels]);
    const notNow = dialog.getByRole("button", { name: "Not now", exact: true });
    await expect(notNow).toBeFocused();
    await running.page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(replies).toBeFocused();
    expect((await decisions()).settings.egress.jev?.consentedVersion).toBe(
      DECISION_FIRST_APPROVAL_VERSION,
    );
    await expect(replies).toHaveAttribute("aria-checked", "false");

    await pressKey(replies, "Space");
    await expect(notNow).toBeFocused();
    await running.page.keyboard.press("Tab");
    const allow = dialog.getByRole("button", { name: DECISION_USES_WORDS.allow, exact: true });
    await expect(allow).toBeFocused();
    await running.page.keyboard.press("Tab");
    await expect(notNow).toBeFocused();
    await running.page.keyboard.press("Shift+Tab");
    await expect(allow).toBeFocused();
    await running.page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(async () => (await decisions()).settings.egress.jev)
      .toEqual({ enabled: true, consentedVersion: DECISION_APPROVAL_VERSION });
    await expect(replies).toHaveAttribute("aria-checked", "true");
    await expect(uses).not.toContainText(DECISION_USES_WORDS.needsApproval("Jev"));

    // Off and on again, with no dialog: the approval now covers every use.
    await pressKey(replies, "Space");
    await expect.poll(async () => switchOf(await decisions(), replyChecks.id)).toBe(false);
    await expect(replies).toHaveAttribute("aria-checked", "false");
    await pressKey(replies, "Space");
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => switchOf(await decisions(), replyChecks.id)).toBe(true);
    await expect(replies).toHaveAttribute("aria-checked", "true");
    expect(readings.questions).toEqual([]);
  } finally {
    await running.close();
  }
});
