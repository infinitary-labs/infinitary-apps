import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { WRITE_ANSWERED_LEAD } from "../../src/core/orchestrator/deliveryWakes";
import { ACTIONS } from "../../src/shared/actions";
import { formatNumber } from "../../src/shared/i18n/format";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  INTEGRATION_APPROVAL_WORDS,
  INTEGRATION_ASK_WORDS,
  INTEGRATION_NAME_MAX,
  INTEGRATION_RULE_WORDS,
  INTEGRATIONS_BROWSER_SIGN_IN_WORDS,
  INTEGRATIONS_MCP_WORDS,
  INTEGRATIONS_WORDS,
  integrationApprovalsTitle,
  integrationApprovalTitle,
  MCP_RUNS_MAX,
  mcpOwnAppReturn,
  NOT_ALLOWED_WHY,
} from "../../src/shared/integrations";
import { SLACK_MCP_ADDRESS, SLACK_NAME, SLACK_USER_SCOPES } from "../../src/shared/slack";
import { serveSignInNotes } from "../helpers/mcpSignInStandIn";
import {
  addedNote,
  NOTES_ADD_TOOL,
  NOTES_LATER_TOOL,
  NOTES_LIST_TITLE,
  publishNotes,
  SAMPLE_NOTES,
} from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { serveSlack } from "../helpers/slackStandIn";
import { cardBody } from "./frames";
import { handoverCard, leaveSettings, offeredCard } from "./handoverCards";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { APP_CATALOG_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { feedLineOf } from "./rails";
import {
  MCP_NOTES_ACTION,
  MCP_NOTES_CHANGE_MARKER,
  MCP_NOTES_FIRSTMATE_MARKER,
  MCP_NOTES_FIRSTMATE_REASON,
  MCP_NOTES_FIRSTMATE_REMINDER,
  MCP_NOTES_NAME,
  MCP_NOTES_PROMPT_MARKER,
  MCP_NOTES_REASON,
  MCP_NOTES_REMINDER,
  MCP_NOTES_REPORT_PREFIX,
  MCP_NOTES_SECOND_REMINDER,
  MCP_NOTES_THREE,
  MCP_NOTES_THREE_MARKER,
  MCP_NOTES_TWICE_MARKER,
  type McpNotesFirstmateSeen,
  mcpNotes,
  mcpNotesFirstmate,
  mcpNotesThree,
  mcpNotesTwice,
} from "./scenarios/mcpNotes";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { showCard, shownCard } from "./stack";
import { focusOn, pressKey, runFromSearch, typeInto, untilFocused } from "./windowKeys";

/**
 * An MCP server as an integration (INF-781; the captain's "a MCP server
 * should also be treated as an integration", and INF-775's plan check: "a
 * journey that adds a stand-in server from Settings and calls one of its
 * actions from a crewmate's shell").
 *
 * - Promised result: the "MCP server" chip's form, filled and sent by keys
 *   alone, connects the server and opens its new row on the server's own
 *   tools (the captain's q7, "trust the server's list and show it after"),
 *   every action asking; a crewmate's reasoned read raises the host's card,
 *   Always allow saves its grant, Not now runs nothing, Only this time adds
 *   a reminder without a grant, and keyboard Settings changes the read's rule.
 *   In the second test, the first mate's own reasoned change raises the same
 *   host card with no task of its own, Only this time highlighted; that
 *   click adds its reminder once and the first mate hears it (INF-1108).
 *   In the third, a crewmate's change card offers Allow for the rest of this
 *   task; that choice by keys runs its call, and the crewmate's next call of
 *   the same action runs with no card while the rule stays Ask (INF-2993).
 *   In the fourth, a crewmate's three calls, the second and third made
 *   while the first one's card waits, fold into one card that lists them;
 *   one unticked by keys is refused and two run, and the crewmate hears all
 *   three outcomes in one message (INF-2993 piece 2).
 * - Data: the stand-in notes server (`tests/helpers/mcpStandIn.ts`) in the
 *   2026-07-28 protocol era, run as a program on this computer over stdio,
 *   reading a notes file in this test's folder.
 * - Completion signal: the task's report carries the notes the server
 *   listed, and `window.infinitary.integrations.list()` holds the row; the
 *   first mate's `write-answered` wake reaches its scripted model; the third
 *   task's report carries the server's answer to its second call; the
 *   fourth's report carries the one message naming all three outcomes.
 * - Platform prerequisites: Node running the stand-in from its TypeScript
 *   source, as the unit test does; nothing leaves this computer.
 * - Shared resources: none; the app, its folder and the server are this
 *   test's own.
 */

const STAND_IN = join(process.cwd(), "tests", "helpers", "mcpStandIn.ts");

async function approval(page: Page, title: string) {
  // INF-950: crew startup and its shell call precede the host's approval.
  // Wait for that fact before showCard checks the presentation transition.
  await expect
    .poll(
      () =>
        page.evaluate(
          async (wanted) =>
            (await window.infinitary.cards.list()).some((card) => card.title === wanted),
          title,
        ),
      { timeout: 60_000 },
    )
    .toBe(true);
  await showCard(page, title);
  return shownCard(page, title);
}

function notesServer(prefix: string): { notes: string; runs: string } {
  const notes = join(scratchDir(prefix), "notes.json");
  writeFileSync(notes, JSON.stringify({ notes: SAMPLE_NOTES }));
  // The program and its arguments as a person writes them, quoted where a folder has a space.
  return { notes, runs: `'${process.execPath}' '${STAND_IN}' stdio modern '${notes}'` };
}

/** What the saved yeses hold, whole, or nothing before the first is saved. */
function approvalsFile(userData: string): string {
  try {
    return readFileSync(join(userData, "integrations", "action-approvals.json"), "utf8");
  } catch {
    return "";
  }
}

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
});

test("an MCP server added from Settings by keys alone shows its own tools, and a crewmate reads through it", async () => {
  const { notes, runs } = notesServer("infinitary-mcp-notes-");
  launched = await launchApp({ withMockProvider: true, scenarios: [mcpNotes] });
  const { app, page } = launched;
  const view = () => page.evaluate(() => window.infinitary.integrations.list());
  const approvalFor = (title: string) => approval(page, title);

  await test.step("the chip's form adds the server and opens its row on its tools", async () => {
    await runFromSearch(app, page, "settings.integrations");
    const tab = settingsSection(page, "integrations");
    await expect(tab).toContainText(INTEGRATIONS_WORDS.intro);
    await pressKey(tab.locator('[data-integration-add="mcp"] button'), "Enter");
    const form = tab.locator("[data-integration-mcp-form]");
    const name = form.getByLabel(INTEGRATIONS_MCP_WORDS.name);
    await untilFocused(name);
    const runsField = form.getByLabel(INTEGRATIONS_MCP_WORDS.runs);
    const connect = form.getByRole("button", { name: INTEGRATIONS_MCP_WORDS.connect });
    // INF-7147: a name over its 64 characters, or Runs over 2,048, was sent
    // and refused as "malformed request"; the form names the field first.
    await name.fill("n".repeat(INTEGRATION_NAME_MAX + 1));
    await runsField.fill(runs);
    await expect(form.locator('[data-integration-mcp-too-long="name"]')).toHaveText(
      m.integrationsMcpNameTooLong({ max: formatNumber(INTEGRATION_NAME_MAX) }),
    );
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(connect).toBeDisabled();
    const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidenceDir) await regionShot(form, join(evidenceDir, "form-long-name-after.png"));
    await name.fill(MCP_NOTES_NAME);
    await runsField.fill(`${runs} ${"r".repeat(MCP_RUNS_MAX)}`);
    await expect(form.locator('[data-integration-mcp-too-long="runs"]')).toHaveText(
      m.integrationsMcpRunsTooLong({ max: formatNumber(MCP_RUNS_MAX) }),
    );
    await expect(form.locator('[data-integration-mcp-too-long="name"]')).toHaveCount(0);
    await expect(connect).toBeDisabled();
    if (evidenceDir) await regionShot(form, join(evidenceDir, "form-long-runs-after.png"));
    await runsField.fill("");
    await expect(form.locator("[data-integration-mcp-too-long]")).toHaveCount(0);
    await name.fill("");
    await typeInto(name, MCP_NOTES_NAME);
    await pressKey(name, "Tab");
    await untilFocused(runsField);
    await typeInto(runsField, runs, { insert: true });
    await pressKey(runsField, "Enter");

    const row = tab.locator('[data-integration-row="mcp-notes"]');
    await expect(row).toContainText(INTEGRATIONS_MCP_WORDS.connected, { timeout: 30_000 });
    await expect(form).toHaveCount(0);
    await expect(tab.locator('[data-integration-toggle="mcp-notes"]')).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const actions = tab.locator('[data-integration-actions="mcp-notes"]');
    await expect(
      actions.locator(`[data-integration-action="${MCP_NOTES_ACTION}"] [data-integration-rule]`),
    ).toHaveText(INTEGRATION_RULE_WORDS.ask);
    await expect(
      actions.locator(`[data-integration-action="${NOTES_ADD_TOOL}"] [data-integration-rule]`),
    ).toHaveText(INTEGRATION_RULE_WORDS.ask);
    await expect(actions.locator('[data-integration-event="resource_changed"]')).toContainText(
      INTEGRATIONS_MCP_WORDS.events,
    );
    // The row's line never draws the command; the open row draws it whole under its actions.
    await expect(row).not.toContainText(runs);
    await expect(tab.locator('[data-integration-runs="mcp-notes"]')).toHaveText(runs);
    expect(
      (await view()).integrations.map((entry) => [entry.id, entry.kind, entry.health]),
    ).toEqual([["mcp-notes", "mcp", "ok"]]);
  });

  await test.step("the connection’s three-dot menu opens and cancels the command editor by keyboard", async () => {
    const tab = settingsSection(page, "integrations");
    const row = tab.locator('[data-integration-row="mcp-notes"]');
    const label = m.settingsIntegrationsActionsLabel({ name: MCP_NOTES_NAME });
    const trigger = row.getByRole("button", { name: label });
    const edit = m.integrationsMcpEditCommand();
    await expect(tab.getByRole("button", { name: edit, exact: true })).toHaveCount(0);
    await pressKey(row.locator("[data-integration-toggle]"), "Enter");
    await pressKey(trigger, "Enter");
    const item = page.getByRole("menu", { name: label }).getByRole("menuitem", { name: edit });
    await expect(item).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    const editor = tab.getByRole("form", { name: edit });
    const field = editor.getByLabel(INTEGRATIONS_MCP_WORDS.runs);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(runs);
    await pressKey(field, "Escape");
    await expect(editor).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  await test.step("a crewmate calls one of its reads from its shell and reports the answer", async () => {
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-screen-label]")).not.toHaveAttribute(
      "data-screen-label",
      "Settings",
    );
    // INF-1110: the Settings addition names the server in its completed record
    // and in the Activity the captain returns to, not the integration list.
    const addition = ACTIONS["integration-add-mcp"].done({ name: MCP_NOTES_NAME });
    const board = await page.evaluate(() => window.infinitary.tasks.board());
    expect(
      board.tasks.filter((task) => task.kind === "operation" && task.title === addition),
    ).toMatchObject([{ status: "done", outcomeSummary: addition }]);
    await expect(
      feedLineOf(page, { type: "personalized", actor: "captain", text: addition }),
    ).toBeVisible();
    const title = `${MCP_NOTES_PROMPT_MARKER} for the week`;
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await input.press("Enter");
    const approvalTitle = integrationApprovalTitle(NOTES_LIST_TITLE, MCP_NOTES_NAME);
    const approval = await approvalFor(approvalTitle);
    await expect(cardBody(page, approvalTitle).locator("body")).toContainText(MCP_NOTES_REASON);
    const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidenceDir) {
      await resizeWindow(app, page, { width: 1280, height: 700 });
      await pressKey(approval.locator('[data-card-size-toggle="maximize"]'), "Enter");
    }
    if (evidenceDir) {
      await regionShot(approval, join(evidenceDir, "read-approval-after.png"));
      await heroShot(app, page, { region: approval, name: "integration-action-approval" });
    }
    await pressKey(
      approval.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.always, exact: true }),
      "Enter",
    );

    const outcome = async (): Promise<string> =>
      page.evaluate(async (wanted) => {
        const row = (await window.infinitary.tasks.board()).tasks.find(
          (task) => task.title === wanted,
        );
        return row ? ((await window.infinitary.tasks.detail(row.id))?.outcome ?? "") : "";
      }, title);
    await expect.poll(outcome, { timeout: 60_000 }).toContain(MCP_NOTES_REPORT_PREFIX);
    const report = await outcome();
    // Keep the server's actual answer in the successful CI log too (INF-1124).
    console.info(`[mcp-notes report]\n${report}`);
    for (const [index, note] of SAMPLE_NOTES.entries())
      expect(report).toContain(`${index + 1}. ${note}`);
    expect(
      (await view()).integrations[0]?.actions.find((a) => a.name === MCP_NOTES_ACTION)?.rule,
    ).toBe("allow");
    await input.fill(`${SPAWN_PROMPT_MARKER} ${MCP_NOTES_CHANGE_MARKER}`);
    await input.press("Enter");
    const outwardTitle = integrationApprovalTitle(NOTES_ADD_TOOL, MCP_NOTES_NAME);
    let outward = await approvalFor(outwardTitle);
    // A refusal runs nothing and does not turn this action into Always allowed.
    await pressKey(
      outward.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.deny, exact: true }),
      "Enter",
    );
    await expect
      .poll(async () => {
        const rows = await page.evaluate(() => window.infinitary.tasks.board());
        const row = rows.tasks.find((task) => task.title === MCP_NOTES_CHANGE_MARKER);
        return row
          ? await page.evaluate(
              async (id) => (await window.infinitary.tasks.detail(id))?.outcome,
              row.id,
            )
          : "";
      })
      .toContain("sent nothing");
    expect(JSON.parse(readFileSync(notes, "utf8")).notes).not.toContain(MCP_NOTES_REMINDER);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${MCP_NOTES_CHANGE_MARKER} again`);
    await input.press("Enter");
    outward = await approvalFor(outwardTitle);
    const keptCard = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (card) => card.title === outwardTitle,
    );
    expect(keptCard?.actions.find((action) => action.default)?.label).toBe(
      INTEGRATION_APPROVAL_WORDS.once,
    );
    if (evidenceDir) {
      const maximize = outward.locator('[data-card-size-toggle="maximize"]');
      if (await maximize.count()) await pressKey(maximize, "Enter");
      await regionShot(outward, join(evidenceDir, "outward-approval-after.png"));
    }
    await pressKey(
      outward.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.once, exact: true }),
      "Enter",
    );
    await expect
      .poll(async () => JSON.parse(readFileSync(notes, "utf8")).notes)
      .toContain(MCP_NOTES_REMINDER);
    expect(
      (await view()).integrations[0]?.actions.find((a) => a.name === NOTES_ADD_TOOL)?.rule,
    ).toBe("ask");
    if (evidenceDir) await resizeWindow(app, page, { width: 1280, height: 800 });
    await runFromSearch(app, page, "settings.integrations");
    const settings = settingsSection(page, "integrations");
    const actionRow = settings.locator(`[data-integration-action="${MCP_NOTES_ACTION}"]`);
    if (!(await actionRow.isVisible()))
      await pressKey(settings.locator('[data-integration-toggle="mcp-notes"]'), "Enter");
    const choice = actionRow.locator("[data-integration-rule]");
    await pressKey(choice, "Enter");
    await expect(choice).toHaveText(INTEGRATION_RULE_WORDS.ask);
    await pressKey(choice, "Enter");
    await expect(choice).toHaveText(INTEGRATION_RULE_WORDS.allow);
    if (evidenceDir)
      await regionShot(
        settings.locator('[data-integration-actions="mcp-notes"]'),
        join(evidenceDir, "settings-after.png"),
      );

    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence) writeFileSync(join(evidence, "integrations-mcp-report.txt"), `${report}\n`);
  });
});

test("the first mate's own change on an MCP server waits for the app's card, then runs once", async () => {
  const { notes, runs } = notesServer("infinitary-mcp-firstmate-");
  const firstmateSeen: McpNotesFirstmateSeen = { wakes: [] };
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [mcpNotesFirstmate(firstmateSeen)],
  });
  const { page } = launched;
  const view = () => page.evaluate(() => window.infinitary.integrations.list());
  // The first journey adds the server by keys; this one adds it the same way Settings does.
  await page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: MCP_NOTES_NAME,
    runs,
  });
  expect((await view()).integrations[0]?.actions.find((a) => a.name === NOTES_ADD_TOOL)?.rule).toBe(
    "ask",
  );

  const input = promptInput(page);
  await input.click();
  await input.fill(MCP_NOTES_FIRSTMATE_MARKER);
  await input.press("Enter");
  const title = integrationApprovalTitle(NOTES_ADD_TOOL, MCP_NOTES_NAME);
  const card = await approval(page, title);
  await expect(cardBody(page, title).locator("body")).toContainText(MCP_NOTES_FIRSTMATE_REASON);
  const held = (await page.evaluate(() => window.infinitary.cards.list())).find(
    (shown) => shown.title === title,
  );
  expect(held?.taskId).toBeUndefined();
  expect(held?.actions.find((action) => action.default)?.label).toBe(
    INTEGRATION_APPROVAL_WORDS.once,
  );
  expect(JSON.parse(readFileSync(notes, "utf8")).notes).not.toContain(MCP_NOTES_FIRSTMATE_REMINDER);
  await pressKey(
    card.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.once, exact: true }),
    "Enter",
  );
  await expect
    .poll(async () => JSON.parse(readFileSync(notes, "utf8")).notes)
    .toContain(MCP_NOTES_FIRSTMATE_REMINDER);
  await expect.poll(() => firstmateSeen.wakes.length, { timeout: 60_000 }).toBe(1);
  const kept: string[] = JSON.parse(readFileSync(notes, "utf8")).notes;
  expect(firstmateSeen.wakes[0]).toContain(WRITE_ANSWERED_LEAD);
  // The stand-in's own answer to the call, carried back to the first mate.
  expect(firstmateSeen.wakes[0]).toContain(addedNote(kept.length));
  expect((await view()).integrations[0]?.actions.find((a) => a.name === NOTES_ADD_TOOL)?.rule).toBe(
    "ask",
  );
});

// INF-2993, the captain's picks: Allow for the rest of this task covers "The
// same action, kind of request and place" for that task's crewmate, so its
// later call of the same action runs without another card. Same data as
// above; the completion signal is both reminders in the notes file and the
// task's report carrying the server's answer to the second call.
test("a crewmate's change allowed for the rest of its task runs its next call without another card", async () => {
  const { notes, runs } = notesServer("infinitary-mcp-task-allow-");
  launched = await launchApp({ withMockProvider: true, scenarios: [mcpNotesTwice] });
  const { app, page } = launched;
  const view = () => page.evaluate(() => window.infinitary.integrations.list());
  await page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: MCP_NOTES_NAME,
    runs,
  });

  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${MCP_NOTES_TWICE_MARKER}`);
  await input.press("Enter");
  const title = integrationApprovalTitle(NOTES_ADD_TOOL, MCP_NOTES_NAME);
  const card = await approval(page, title);
  // An MCP server's action is covered whole (src/core/integrations/scopes.ts).
  await expect(
    cardBody(page, title)
      .locator("[data-inf-ask-reach] dt")
      .filter({ hasText: new RegExp(`^${INTEGRATION_APPROVAL_WORDS.task}$`) })
      .locator("xpath=following-sibling::dd[1]"),
  ).toHaveText(INTEGRATION_ASK_WORDS.taskWhole);
  const held = (await page.evaluate(() => window.infinitary.cards.list())).find(
    (shown) => shown.title === title,
  );
  expect(held?.actions.map((action) => action.label)).toEqual([
    INTEGRATION_APPROVAL_WORDS.deny,
    INTEGRATION_APPROVAL_WORDS.once,
    INTEGRATION_APPROVAL_WORDS.always,
    INTEGRATION_APPROVAL_WORDS.task,
  ]);
  expect(held?.actions.find((action) => action.default)?.label).toBe(
    INTEGRATION_APPROVAL_WORDS.once,
  );
  const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (evidenceDir) {
    await resizeWindow(app, page, { width: 1280, height: 760 });
    const maximize = card.locator('[data-card-size-toggle="maximize"]');
    if (await maximize.count()) await pressKey(maximize, "Enter");
    await regionShot(card, join(evidenceDir, "task-allow-approval-after.png"));
    await heroShot(app, page, { region: card, name: "integration-allow-for-task" });
  }
  await pressKey(
    card.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.task, exact: true }),
    "Enter",
  );

  await expect
    .poll(async () => JSON.parse(readFileSync(notes, "utf8")).notes, { timeout: 60_000 })
    .toEqual([...SAMPLE_NOTES, MCP_NOTES_REMINDER, MCP_NOTES_SECOND_REMINDER]);
  const outcome = async (): Promise<string> =>
    page.evaluate(async (wanted) => {
      const row = (await window.infinitary.tasks.board()).tasks.find(
        (task) => task.title === wanted,
      );
      return row ? ((await window.infinitary.tasks.detail(row.id))?.outcome ?? "") : "";
    }, MCP_NOTES_TWICE_MARKER);
  await expect.poll(outcome, { timeout: 60_000 }).toContain(MCP_NOTES_REPORT_PREFIX);
  // The stand-in's own answer to the second call, which raised no card.
  expect(await outcome()).toContain(addedNote(SAMPLE_NOTES.length + 2));
  expect(
    (await page.evaluate(() => window.infinitary.cards.list())).filter(
      (shown) => shown.title === title,
    ),
  ).toEqual([]);
  // The choice kept nothing in Settings: the action still asks.
  expect((await view()).integrations[0]?.actions.find((a) => a.name === NOTES_ADD_TOOL)?.rule).toBe(
    "ask",
  );
});

// INF-2993 piece 2, the captain's pick "Every ask that arrives while the
// card waits": a crewmate's three calls to one connection raise one card
// listing them, a row unticked by keys is refused with the app's words, the
// other two run once, and one message tells the crewmate every outcome. Same
// data as above; the completion signal is the notes file holding the two
// reminders and the task's report carrying that one message.
test("a crewmate's asks to one connection fold into one card, and a row unticked by keys is refused", async () => {
  const { notes, runs } = notesServer("infinitary-mcp-fold-");
  launched = await launchApp({ withMockProvider: true, scenarios: [mcpNotesThree] });
  const { app, page } = launched;
  await page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: MCP_NOTES_NAME,
    runs,
  });

  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${MCP_NOTES_THREE_MARKER}`);
  await input.press("Enter");
  const title = integrationApprovalsTitle(MCP_NOTES_THREE.length, MCP_NOTES_NAME);
  const card = await approval(page, title);
  const frame = cardBody(page, title);
  const rows = frame.locator("[data-inf-ask-row]");
  await expect(rows).toHaveCount(MCP_NOTES_THREE.length);
  for (const [index, note] of MCP_NOTES_THREE.entries()) {
    await expect(rows.nth(index)).toContainText(note.text);
    await expect(rows.nth(index)).toContainText(note.reason);
  }
  expect(
    (await page.evaluate(() => window.infinitary.cards.list())).filter((shown) =>
      shown.id.startsWith("integration-ask-"),
    ),
  ).toHaveLength(1);
  const held = (await page.evaluate(() => window.infinitary.cards.list())).find(
    (shown) => shown.title === title,
  );
  expect(held?.actions.find((action) => action.default)?.label).toBe(
    INTEGRATION_APPROVAL_WORDS.once,
  );
  const [first, left, third] = MCP_NOTES_THREE;
  await pressKey(rows.filter({ hasText: left.text }).getByRole("checkbox"), " ");
  await expect(rows.filter({ hasText: left.text }).getByRole("checkbox")).not.toBeChecked();
  const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (evidenceDir) {
    await resizeWindow(app, page, { width: 1280, height: 1240 });
    const maximize = card.locator('[data-card-size-toggle="maximize"]');
    if (await maximize.count()) await pressKey(maximize, "Enter");
    // Ticking the box scrolled the card to it; the picture starts at its top.
    await card.evaluate((root) => {
      for (const node of [root, ...root.querySelectorAll("*")]) node.scrollTop = 0;
    });
    await frame.locator("html").evaluate(() => window.scrollTo(0, 0));
    await regionShot(card, join(evidenceDir, "fold-approval-after.png"));
    await heroShot(app, page, { region: card, name: "integration-fold-asks" });
  }
  await pressKey(
    card.getByRole("button", {
      name: INTEGRATION_APPROVAL_WORDS.once,
      exact: true,
    }),
    "Enter",
  );

  await expect
    .poll(async () => JSON.parse(readFileSync(notes, "utf8")).notes, { timeout: 60_000 })
    .toEqual([...SAMPLE_NOTES, first.text, third.text]);
  const outcome = async (): Promise<string> =>
    page.evaluate(async (wanted) => {
      const row = (await window.infinitary.tasks.board()).tasks.find(
        (task) => task.title === wanted,
      );
      return row ? ((await window.infinitary.tasks.detail(row.id))?.outcome ?? "") : "";
    }, MCP_NOTES_THREE_MARKER);
  await expect.poll(outcome, { timeout: 60_000 }).toContain(MCP_NOTES_REPORT_PREFIX);
  const report = await outcome();
  expect(report).toContain(NOT_ALLOWED_WHY);
  expect(report).toContain(addedNote(SAMPLE_NOTES.length + 1));
  expect(report).toContain(addedNote(SAMPLE_NOTES.length + 2));
  if (evidenceDir) writeFileSync(join(evidenceDir, "fold-report.txt"), `${report}\n`);
  expect(
    (await page.evaluate(() => window.infinitary.cards.list())).filter((shown) =>
      shown.id.startsWith("integration-ask-"),
    ),
  ).toEqual([]);
});

/**
 * An MCP server at an address that asks for a sign-in (docs/integrations.md,
 * "MCP servers that sign in"; the plan for web MCP sign-ins: "the journey
 * signs in by keyboard").
 *
 * - Promised result: the MCP form, filled and sent by keys, opens the
 *   server's sign-in page in the browser and says to finish there, naming
 *   the page's address, with Open the page again taking the keyboard; that
 *   button opens the same page again, and once the browser comes back the
 *   row opens on the server's tools, its lasting key in Secrets and in no
 *   file.
 * - Data: the stand-in notes server behind its sign-in
 *   (`tests/helpers/mcpSignInStandIn.ts`), both on this computer.
 * - Completion signal: the row's tools, and the stand-in's record of one
 *   registered app and one lasting key.
 * - Platform prerequisites: none beyond the app; the system browser is a
 *   recorder, and the test follows the page itself the way a browser does.
 * - Shared resources: none; the app, its folder, its Secrets and the
 *   servers are this test's own.
 */
test("an MCP server that asks for a sign-in signs in from Settings by keys", async () => {
  const userDataDir = scratchDir("infinitary-mcp-sign-in-");
  const stand = await serveSignInNotes("modern");
  try {
    launched = await launchSecrets({ userDataDir });
    const { app, page } = launched;
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __fmOpened?: string[] }).__fmOpened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    const opened = () =>
      app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);

    await test.step("Connect opens the sign-in page and the form says to finish in the browser", async () => {
      await runFromSearch(app, page, "settings.integrations");
      const tab = settingsSection(page, "integrations");
      await pressKey(tab.locator('[data-integration-add="mcp"] button'), "Enter");
      const form = tab.locator("[data-integration-mcp-form]");
      const name = form.getByLabel(INTEGRATIONS_MCP_WORDS.name);
      await untilFocused(name);
      await typeInto(name, MCP_NOTES_NAME);
      await pressKey(name, "Tab");
      const runsField = form.getByLabel(INTEGRATIONS_MCP_WORDS.runs);
      await untilFocused(runsField);
      await typeInto(runsField, stand.url, { insert: true });
      await pressKey(runsField, "Enter");

      const waiting = tab.locator(`[data-integration-mcp-signing-in="${MCP_NOTES_NAME}"]`);
      await expect(waiting).toContainText(
        INTEGRATIONS_BROWSER_SIGN_IN_WORDS.waiting(MCP_NOTES_NAME),
        { timeout: 30_000 },
      );
      await expect(waiting).toContainText(
        m.integrationsSignInPageAt({ host: new URL(stand.issuer).host }),
      );
      await expect.poll(async () => (await opened()).length).toBe(1);
      expect((await opened())[0]?.startsWith(`${stand.issuer}/authorize?`)).toBe(true);

      const again = waiting.getByRole("button", {
        name: INTEGRATIONS_BROWSER_SIGN_IN_WORDS.again,
        exact: true,
      });
      await untilFocused(again);
      await pressKey(again, "Enter");
      await expect.poll(async () => (await opened()).length).toBe(2);
      const [first, second] = await opened();
      expect(second).toBe(first);
    });

    await test.step("the browser comes back and the row opens on the server's tools", async () => {
      const tab = settingsSection(page, "integrations");
      const [page0 = ""] = await opened();
      expect(await stand.browse(page0)).toContain(
        m.integrationsSignInPageSignedIn({ name: MCP_NOTES_NAME }),
      );
      const row = tab.locator('[data-integration-row="mcp-notes"]');
      await expect(row).toContainText(INTEGRATIONS_MCP_WORDS.connected, { timeout: 30_000 });
      await expect(tab.locator("[data-integration-mcp-signing-in]")).toHaveCount(0);
      const actions = tab.locator('[data-integration-actions="mcp-notes"]');
      await expect(
        actions.locator(`[data-integration-action="${MCP_NOTES_ACTION}"] [data-integration-rule]`),
      ).toHaveText(INTEGRATION_RULE_WORDS.ask);
      expect(stand.clients.size).toBe(1);
      expect(stand.lasting.size).toBe(1);
      const view = await page.evaluate(() => window.infinitary.integrations.list());
      expect(view.integrations.map((entry) => [entry.id, entry.signIn, entry.health])).toEqual([
        ["mcp-notes", true, "ok"],
      ]);
      const written = ["mcp.json", "mcp-sign-ins.json"]
        .map((file) => readFileSync(join(userDataDir, "integrations", file), "utf8"))
        .join("\n");
      for (const key of [...stand.lasting, ...stand.access]) expect(written).not.toContain(key);
      expect(JSON.stringify(view)).not.toContain([...stand.lasting][0]);
    });
  } finally {
    await launched?.close();
    launched = undefined;
    await stand.close();
  }
});

/**
 * A web MCP server whose sign-in lets no app register itself, connected
 * with an app the person registered there (docs/integrations.md, "An app of
 * the person's own"; the goal: "let the person enter their own app's ID and
 * secret, kept in Secrets, and sign in with it"; and the captain's answer to
 * question 1 of the X integration plan, "Any pair; the waiting form names
 * the token host").
 *
 * - Promised result: Connect is refused before the browser opens, naming
 *   "Use an app of your own"; that button, by keys, shows the fixed return
 *   address and takes the app's ID and secret; Connect then opens the
 *   sign-in page for that app and its return address, the wait naming the
 *   token address's host, which is not the page's; once the browser comes
 *   back the code and secret reach only that host, and the row opens with
 *   the secret in no file or view.
 * - Data: the stand-in notes server behind a sign-in with no registration
 *   address, whose token address is on a host of its own as X's, Box's and
 *   Google's are, and which knows one app returning to the fixed address
 *   (`tests/helpers/mcpSignInStandIn.ts`), all on this computer.
 * - Completion signal: the row's tools, and the stand-in's record of that
 *   one app and one lasting key.
 * - Platform prerequisites: the fixed return port free on this computer;
 *   the system browser is a recorder, and the test follows the page itself.
 * - Shared resources: the fixed return port, for the sign-in's few seconds.
 */
test("an MCP server that needs an app of your own signs in with its ID and secret by keys", async () => {
  const userDataDir = scratchDir("infinitary-mcp-own-app-");
  const appId = "1234567890.0987654321";
  const appSecret = "own-app-secret-5f1c9e";
  const stand = await serveSignInNotes("modern", {
    register: false,
    clientAuth: "client_secret_post",
    tokenElsewhere: true,
    ownApp: { id: appId, redirect: mcpOwnAppReturn(), secret: appSecret },
  });
  const tokenHost = new URL(stand.tokenAddress).host;
  try {
    launched = await launchSecrets({ userDataDir });
    const { app, page } = launched;
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __fmOpened?: string[] }).__fmOpened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    const opened = () =>
      app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);
    const tab = settingsSection(page, "integrations");
    const form = tab.locator("[data-integration-mcp-form]");

    await test.step("Connect is refused before the browser opens, naming the app of your own", async () => {
      await runFromSearch(app, page, "settings.integrations");
      await pressKey(tab.locator('[data-integration-add="mcp"] button'), "Enter");
      const name = form.getByLabel(INTEGRATIONS_MCP_WORDS.name);
      await untilFocused(name);
      await typeInto(name, MCP_NOTES_NAME);
      await pressKey(name, "Tab");
      const runsField = form.getByLabel(INTEGRATIONS_MCP_WORDS.runs);
      await untilFocused(runsField);
      await typeInto(runsField, stand.url, { insert: true });
      await pressKey(runsField, "Enter");
      await expect(form.locator("[data-integration-mcp-problem]")).toContainText(
        m.integrationsMcpNoRegistration({ name: MCP_NOTES_NAME }),
        { timeout: 30_000 },
      );
      expect(await opened()).toEqual([]);
    });

    await test.step("the app's fields take its ID and secret by keys, and Connect signs in with it", async () => {
      const toggle = form.getByRole("button", { name: m.integrationsMcpOwnApp(), exact: true });
      await pressKey(toggle, "Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(form.locator("[data-integration-mcp-own-app-return]")).toHaveText(
        mcpOwnAppReturn(),
      );
      const copy = form.getByRole("button", { name: m.integrationsMcpOwnAppCopy(), exact: true });
      await pressKey(toggle, "Tab");
      await pressKey(copy, "Tab");
      const idField = form.getByLabel(m.integrationsMcpOwnAppId(), { exact: true });
      await untilFocused(idField);
      await typeInto(idField, appId);
      await pressKey(idField, "Tab");
      const secretField = form.getByLabel(m.integrationsMcpOwnAppSecret(), { exact: true });
      await untilFocused(secretField);
      await typeInto(secretField, appSecret);
      await pressKey(secretField, "Enter");

      const waiting = tab.locator(`[data-integration-mcp-signing-in="${MCP_NOTES_NAME}"]`);
      await expect(waiting).toContainText(
        INTEGRATIONS_BROWSER_SIGN_IN_WORDS.waiting(MCP_NOTES_NAME),
        {
          timeout: 30_000,
        },
      );
      await expect.poll(async () => (await opened()).length).toBe(1);
      const [signInPage = ""] = await opened();
      const asked = new URL(signInPage);
      expect(asked.host).not.toBe(tokenHost);
      await expect(waiting).toContainText(m.integrationsSignInPageAt({ host: asked.host }));
      await expect(waiting.locator("[data-integration-mcp-token-host]")).toHaveText(
        m.integrationsMcpOwnAppTokenAt({ host: tokenHost }),
      );
      expect(asked.searchParams.get("client_id")).toBe(appId);
      expect(asked.searchParams.get("redirect_uri")).toBe(mcpOwnAppReturn());
      expect(await stand.browse(signInPage)).toContain(
        m.integrationsSignInPageSignedIn({ name: MCP_NOTES_NAME }),
      );
    });

    await test.step("the row opens, the secret in no file or view", async () => {
      const row = tab.locator('[data-integration-row="mcp-notes"]');
      await expect(row).toContainText(INTEGRATIONS_MCP_WORDS.connected, { timeout: 30_000 });
      expect([...stand.clients.keys()]).toEqual([appId]);
      expect(stand.lasting.size).toBe(1);
      expect(stand.tokenHosts).toEqual([tokenHost]);
      const view = await page.evaluate(() => window.infinitary.integrations.list());
      expect(view.integrations.map((entry) => [entry.id, entry.signIn, entry.health])).toEqual([
        ["mcp-notes", true, "ok"],
      ]);
      const written = ["mcp.json", "mcp-sign-ins.json", "mcp-sign-in-apps.json"]
        .map((file) => readFileSync(join(userDataDir, "integrations", file), "utf8"))
        .join("\n");
      for (const secret of [appSecret, ...stand.lasting, ...stand.access])
        expect(written).not.toContain(secret);
      expect(JSON.stringify(view)).not.toContain(appSecret);
    });
  } finally {
    await launched?.close();
    launched = undefined;
    await stand.close();
  }
});

/**
 * Slack through the team's own Slack app (docs/integrations.md, "Slack";
 * the approved plan's part 1: a Slack button opens a setup that works from
 * the keyboard, and the first mate's offer opens it with nothing started).
 *
 * - Promised result: the Slack chip opens the setup; its button opens
 *   Slack's create page with the manifest; the Client ID and Client Secret
 *   typed by keys and Connect sign in with that app; the row keeps Slack's
 *   address, its send tools send and its read tools read, and the secret is
 *   in no file or view; the first mate's card for a second workspace opens
 *   the setup by that name, with no page opened and no sign-in waiting.
 * - Data: the stand-in Slack (`tests/helpers/slackStandIn.ts`), reached in
 *   Slack's address's place through `INFINITARY_SLACK_URL`, behind a
 *   sign-in that knows one app returning to the fixed address.
 * - Completion signal: the row's effects, and the stand-in's record of that
 *   one app and one lasting key.
 * - Platform prerequisites: the fixed return port free on this computer;
 *   the system browser is a recorder, and the test follows the page itself.
 * - Shared resources: the fixed return port, for the sign-in's few seconds.
 */
test("Slack connects through the team's own app from its setup by keys, and the first mate's card opens the setup", async () => {
  const userDataDir = scratchDir("infinitary-slack-");
  const appId = "30783181203.12823211213939";
  const appSecret = "slack-app-secret-7d41c0";
  const slack = await serveSlack({ id: appId, redirect: mcpOwnAppReturn(), secret: appSecret });
  try {
    launched = await launchSecrets({
      userDataDir,
      env: { INFINITARY_SLACK_URL: slack.notes.url },
    });
    const { app, page } = launched;
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __fmOpened?: string[] }).__fmOpened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    const opened = () =>
      app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);
    const tab = settingsSection(page, "integrations");
    const setup = tab.locator("[data-integration-slack-setup]");

    await test.step("the Slack chip opens the setup, whose button opens Slack's page filled in", async () => {
      await runFromSearch(app, page, "settings.integrations");
      await pressKey(tab.locator("[data-integration-slack]"), "Enter");
      await untilFocused(setup);
      await pressKey(setup, "Tab");
      const openPage = setup.getByRole("button", {
        name: m.integrationsSlackSetupOpenPage(),
        exact: true,
      });
      await untilFocused(openPage);
      await pressKey(openPage, "Enter");
      await expect.poll(async () => (await opened()).length).toBe(1);
      const created = new URL((await opened())[0] ?? "");
      expect(`${created.origin}${created.pathname}`).toBe("https://api.slack.com/apps");
      expect(created.searchParams.get("new_app")).toBe("1");
      const manifest = JSON.parse(created.searchParams.get("manifest_json") ?? "{}");
      expect(manifest.oauth_config).toEqual({
        redirect_urls: [mcpOwnAppReturn()],
        scopes: { user: [...SLACK_USER_SCOPES] },
      });
      expect(manifest.settings).toMatchObject({
        token_rotation_enabled: true,
        is_mcp_enabled: true,
      });
      expect(manifest).not.toHaveProperty("features");
    });

    await test.step("the Client ID and Client Secret typed by keys and Connect sign in with that app", async () => {
      const openPage = setup.getByRole("button", {
        name: m.integrationsSlackSetupOpenPage(),
        exact: true,
      });
      await pressKey(openPage, "Tab");
      const idField = setup.getByLabel(m.integrationsSlackSetupClientId(), { exact: true });
      await untilFocused(idField);
      await typeInto(idField, appId);
      await pressKey(idField, "Tab");
      const secretField = setup.getByLabel(m.integrationsSlackSetupClientSecret(), { exact: true });
      await untilFocused(secretField);
      await typeInto(secretField, appSecret);
      await expect(setup.getByLabel(m.integrationsSlackSetupName(), { exact: true })).toHaveValue(
        SLACK_NAME,
      );
      await pressKey(secretField, "Enter");
      await expect(tab.locator(`[data-integration-mcp-signing-in="${SLACK_NAME}"]`)).toContainText(
        INTEGRATIONS_BROWSER_SIGN_IN_WORDS.waiting(SLACK_NAME),
        { timeout: 30_000 },
      );
      await expect.poll(async () => (await opened()).length).toBe(2);
      const signInPage = (await opened())[1] ?? "";
      const asked = new URL(signInPage);
      expect(asked.searchParams.get("client_id")).toBe(appId);
      expect(asked.searchParams.get("redirect_uri")).toBe(mcpOwnAppReturn());
      expect(await slack.browse(signInPage)).toContain(
        m.integrationsSignInPageSignedIn({ name: SLACK_NAME }),
      );
    });

    await test.step("the row keeps Slack's address with Slack's effects, the secret in no file or view", async () => {
      const row = tab.locator('[data-integration-row="mcp-slack"]');
      await expect(row).toContainText(INTEGRATIONS_MCP_WORDS.connected, { timeout: 30_000 });
      expect([...slack.clients.keys()]).toEqual([appId]);
      expect(slack.lasting.size).toBe(1);
      const view = await page.evaluate(() => window.infinitary.integrations.list());
      const slackRow = view.integrations.find((entry) => entry.id === "mcp-slack");
      expect(slackRow?.runs).toBe(SLACK_MCP_ADDRESS);
      const effect = (name: string) =>
        slackRow?.actions.find((action) => action.name === name)?.effect;
      expect(effect("slack_send_message")).toBe("sends");
      expect(effect("slack_schedule_message")).toBe("sends");
      expect(effect("slack_read_channel")).toBe("reads");
      expect(effect("slack_add_reaction")).toBe("changes");
      const written = ["mcp.json", "mcp-sign-ins.json", "mcp-sign-in-apps.json"]
        .map((file) => readFileSync(join(userDataDir, "integrations", file), "utf8"))
        .join("\n");
      for (const secret of [appSecret, ...slack.lasting, ...slack.access])
        expect(written).not.toContain(secret);
      expect(JSON.stringify(view)).not.toContain(appSecret);
    });

    await test.step("the first mate's card for a second workspace opens the setup by its name, with nothing started", async () => {
      const value = { kind: "mcp", name: "Slack Harbour", runs: SLACK_MCP_ADDRESS };
      const current = await page.evaluate(() => window.infinitary.integrations.list());
      const offer = offeredCard("integration-add", value, current);
      await leaveSettings(page);
      await askFirstmate(
        page,
        APP_CATALOG_PROMPT_MARKER + JSON.stringify({ action: "integration-add", value }),
      );
      const card = await handoverCard(page, offer);
      const before = (await opened()).length;
      await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
      await expect(setup.getByLabel(m.integrationsSlackSetupName(), { exact: true })).toHaveValue(
        "Slack Harbour",
      );
      await expect(tab.locator("[data-integration-mcp-form]")).toHaveCount(0);
      await expect(tab.locator("[data-integration-mcp-signing-in]")).toHaveCount(0);
      expect((await opened()).length).toBe(before);
    });
  } finally {
    await launched?.close();
    launched = undefined;
    await slack.close();
  }
});

/**
 * Upstream issue #496 (the captain's ask to set every action of an MCP server
 * at once): the Every action line over an open row's actions is reached by
 * Tab, Always allow all arms on Enter and names what it covers, Escape takes
 * the arming back, a second Enter saves every action's rule, and the focus
 * stays on the button.
 */
test("an MCP server's Every action line is reached by Tab, arms on Enter and keeps focus", async () => {
  const { runs } = notesServer("infinitary-mcp-every-");
  launched = await launchApp({});
  const { app, page } = launched;
  const { id } = await page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: MCP_NOTES_NAME,
    runs,
  });
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const toggle = tab.locator(`[data-integration-toggle="${id}"]`);
  await expect(tab.locator(`[data-integration-row="${id}"]`)).toContainText(
    INTEGRATIONS_MCP_WORDS.connected,
    { timeout: 30_000 },
  );
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await pressKey(toggle, "Enter");
  const line = tab.locator(`[data-integration-every="${id}"]`);
  const allow = line.locator('[data-integration-every-rule="allow"]');
  const view = () => page.evaluate(() => window.infinitary.integrations.list());
  const actions = (await view()).integrations.find((row) => row.id === id)?.actions ?? [];
  const covered = {
    on: actions.length,
    changes: formatNumber(actions.filter((action) => action.effect !== "reads").length),
  };
  const rules = async () =>
    (await view()).integrations.find((row) => row.id === id)?.actions.map((a) => a.rule);

  await test.step("Tab from the row reaches the line's buttons in order", async () => {
    await focusOn(toggle);
    for (
      let step = 0;
      step < 12 && !(await allow.evaluate((el) => el === document.activeElement));
      step++
    )
      await page.keyboard.press("Tab");
    await untilFocused(allow);
    await page.keyboard.press("Tab");
    await untilFocused(line.locator('[data-integration-every-rule="ask"]'));
    await page.keyboard.press("Tab");
    await untilFocused(line.locator('[data-integration-every-rule="reads"]'));
  });

  await test.step("Enter arms and names what it covers; Escape takes it back and saves nothing", async () => {
    await pressKey(allow, "Enter");
    await expect(line).toContainText(m.settingsIntegrationsEveryAllowArmed(covered));
    await untilFocused(allow);
    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence)
      await regionShot(
        tab.locator(`[data-integration-actions="${id}"]`).locator("xpath=.."),
        join(evidence, "every-action-armed-after.png"),
      );
    await page.keyboard.press("Escape");
    await expect(line.locator("[role=status]")).toHaveCount(0);
    await untilFocused(allow);
    expect(await rules()).toEqual(actions.map(() => "ask"));
  });

  await test.step("a held Enter only arms: its repeats neither confirm nor save, and a distinct press saves", async () => {
    const approvals = () => approvalsFile(launched?.userDataDir ?? "");
    const saved = approvals();
    await focusOn(allow);
    // One key down and held: Playwright sends a repeated keydown (repeat set) for each further down.
    await page.keyboard.down("Enter");
    for (let repeat = 0; repeat < 5; repeat++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(line).toContainText(m.settingsIntegrationsEveryAllowArmed(covered));
    await untilFocused(allow);
    expect(await rules()).toEqual(actions.map(() => "ask"));
    expect(approvals()).toBe(saved);
    // The press that ends the held one is a distinct press: it saves.
  });

  await test.step("a second Enter saves every action and the focus stays", async () => {
    await pressKey(allow, "Enter");
    await expect.poll(rules).toEqual(actions.map(() => "allow"));
    await expect(allow).toHaveAttribute("aria-pressed", "true");
    await untilFocused(allow);
    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence)
      await regionShot(
        tab.locator(`[data-integration-actions="${id}"]`).locator("xpath=.."),
        join(evidence, "every-action-set-after.png"),
      );
  });
});

/**
 * Upstream issue #496, the mixed row: one action Off and one with its own
 * rule. Each button of the Every action line, by keys, sets what is on and
 * leaves the Off action Off, Always allow all needs two distinct presses, and
 * an action's own rule button still works afterwards.
 */
test("an MCP server's Every action buttons set the actions that are on, leave Off alone, and keep each action's own button", async () => {
  const { runs } = notesServer("infinitary-mcp-every-mixed-");
  launched = await launchApp({});
  const { app, page } = launched;
  const { id } = await page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: MCP_NOTES_NAME,
    runs,
  });
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const toggle = tab.locator(`[data-integration-toggle="${id}"]`);
  await expect(tab.locator(`[data-integration-row="${id}"]`)).toContainText(
    INTEGRATIONS_MCP_WORDS.connected,
    { timeout: 30_000 },
  );
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await pressKey(toggle, "Enter");
  const line = tab.locator(`[data-integration-every="${id}"]`);
  const every = (rule: string) => line.locator(`[data-integration-every-rule="${rule}"]`);
  const own = (name: string) =>
    tab.locator(`[data-integration-action="${name}"] [data-integration-rule]`);
  const rulesAre = async (want: Record<string, string>) => {
    for (const [name, rule] of Object.entries(want))
      await expect(own(name)).toHaveAttribute("data-integration-rule", rule);
  };

  await test.step("one action is turned Off by its switch and another gets its own rule", async () => {
    await pressKey(tab.locator('[data-integration-action="get_note"]').getByRole("switch"), " ");
    await pressKey(own(NOTES_ADD_TOOL), "Enter");
    await rulesAre({ list_notes: "ask", get_note: "never", [NOTES_ADD_TOOL]: "allow" });
  });

  const pressed = (rule: string) => expect(every(rule)).toHaveAttribute("aria-pressed", "true");
  const view = () => page.evaluate(() => window.infinitary.integrations.list());
  // An Off action reads Off whatever was saved for it, so read the saved yeses themselves.
  const offHolds = async () => {
    await expect(own("get_note")).toHaveAttribute("data-integration-rule", "never");
    const saved = JSON.parse(
      readFileSync(
        join(launched?.userDataDir ?? "", "integrations", "action-approvals.json"),
        "utf8",
      ),
    ) as Record<string, Record<string, string>>;
    expect(Object.values(saved).flatMap((actions) => Object.keys(actions))).not.toContain(
      "get_note",
    );
  };

  await test.step("Always allow all arms on the first press and saves on a second, Off stays Off", async () => {
    const before = (await view()).integrations.find((row) => row.id === id)?.actions ?? [];
    const on = before.filter((action) => action.enabled);
    await pressKey(every("allow"), "Enter");
    await expect(line).toContainText(
      m.settingsIntegrationsEveryAllowArmed({
        on: on.length,
        changes: formatNumber(on.filter((action) => action.effect !== "reads").length),
      }),
    );
    // The first press only arms: nothing is saved yet.
    const armed = (await view()).integrations.find((row) => row.id === id)?.actions;
    expect(armed?.map((action) => [action.name, action.rule])).toEqual(
      before.map((action) => [action.name, action.rule]),
    );
    await pressKey(every("allow"), "Enter");
    await pressed("allow");
    await rulesAre({ list_notes: "allow", get_note: "never", [NOTES_ADD_TOOL]: "allow" });
    await offHolds();
  });

  await test.step("Ask for all asks for every action that is on, Off stays Off", async () => {
    await pressKey(every("ask"), "Enter");
    await pressed("ask");
    await rulesAre({ list_notes: "ask", get_note: "never", [NOTES_ADD_TOOL]: "ask" });
    await offHolds();
  });

  await test.step("Allow reads, ask for changes allows the read and asks for the change, Off stays Off", async () => {
    await pressKey(every("reads"), "Enter");
    await pressed("reads");
    await rulesAre({ list_notes: "allow", get_note: "never", [NOTES_ADD_TOOL]: "ask" });
    await offHolds();
  });

  await test.step("an action's own button still changes its rule after the line was used", async () => {
    await pressKey(own(NOTES_ADD_TOOL), "Enter");
    await rulesAre({ list_notes: "allow", get_note: "never", [NOTES_ADD_TOOL]: "allow" });
    await pressKey(own("list_notes"), "Enter");
    await rulesAre({ list_notes: "ask", get_note: "never", [NOTES_ADD_TOOL]: "allow" });
  });
});

/**
 * Upstream issue #496: Always allow all covers the actions the person saw. A
 * server that then lists a new tool and rewords one, which a crewmate's next
 * call reads, keeps both asking while the untouched action stays allowed.
 */
test("after Always allow all, a tool the server adds and one it rewords still ask", async () => {
  const { notes, runs } = notesServer("infinitary-mcp-every-later-");
  launched = await launchApp({ withMockProvider: true, scenarios: [mcpNotes] });
  const { app, page } = launched;
  const { id } = await page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: MCP_NOTES_NAME,
    runs,
  });
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const toggle = tab.locator(`[data-integration-toggle="${id}"]`);
  await expect(tab.locator(`[data-integration-row="${id}"]`)).toContainText(
    INTEGRATIONS_MCP_WORDS.connected,
    { timeout: 30_000 },
  );
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await pressKey(toggle, "Enter");
  const every = tab.locator(
    `[data-integration-every="${id}"] [data-integration-every-rule="allow"]`,
  );
  const ruleOf = async (name: string) =>
    (await page.evaluate(() => window.infinitary.integrations.list())).integrations
      .find((row) => row.id === id)
      ?.actions.find((action) => action.name === name)?.rule;

  await test.step("Always allow all saves every action the person saw", async () => {
    await pressKey(every, "Enter");
    await pressKey(every, "Enter");
    await expect.poll(() => ruleOf(NOTES_ADD_TOOL)).toBe("allow");
    expect(await ruleOf(MCP_NOTES_ACTION)).toBe("allow");
    expect(await ruleOf(NOTES_LATER_TOOL)).toBeUndefined();
  });

  await test.step("the server lists a new tool and rewords add_note, and a crewmate's read refreshes them", async () => {
    publishNotes(notes, { notes: SAMPLE_NOTES, later: true });
    await page.keyboard.press("Escape");
    const title = `${MCP_NOTES_PROMPT_MARKER} with a refreshed roster`;
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await input.press("Enter");
    // list_notes was allowed before the update, so no card stands between the crewmate and its answer.
    await expect
      .poll(
        () =>
          page.evaluate(async (wanted) => {
            const row = (await window.infinitary.tasks.board()).tasks.find(
              (task) => task.title === wanted,
            );
            return row ? ((await window.infinitary.tasks.detail(row.id))?.outcome ?? "") : "";
          }, title),
        { timeout: 60_000 },
      )
      .toContain(MCP_NOTES_REPORT_PREFIX);
    await expect.poll(() => ruleOf(NOTES_LATER_TOOL), { timeout: 30_000 }).toBe("ask");
    expect(await ruleOf(NOTES_ADD_TOOL)).toBe("ask");
    expect(await ruleOf(MCP_NOTES_ACTION)).toBe("allow");
  });

  await test.step("a crewmate's call to the reworded action raises the app's card", async () => {
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${MCP_NOTES_CHANGE_MARKER}`);
    await input.press("Enter");
    const card = await approval(page, integrationApprovalTitle(NOTES_ADD_TOOL, MCP_NOTES_NAME));
    await pressKey(
      card.getByRole("button", { name: INTEGRATION_APPROVAL_WORDS.deny, exact: true }),
      "Enter",
    );
    expect(JSON.parse(readFileSync(notes, "utf8")).notes).not.toContain(MCP_NOTES_REMINDER);
  });
});

/**
 * Upstream issue #496: Always allow all covers the connection the person saw.
 * After the press armed it, the connection is replaced (its command edited),
 * and neither the armed press nor the request it would have sent saves a grant.
 */
test("after Always allow all was armed, replacing the connection takes the old press back and saves no grant", async () => {
  const { runs } = notesServer("infinitary-mcp-every-replaced-");
  const other = notesServer("infinitary-mcp-every-replaced-with-");
  launched = await launchApp({});
  const { app, page, userDataDir: userData } = launched;
  const { id } = await page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: MCP_NOTES_NAME,
    runs,
  });
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const toggle = tab.locator(`[data-integration-toggle="${id}"]`);
  await expect(tab.locator(`[data-integration-row="${id}"]`)).toContainText(
    INTEGRATIONS_MCP_WORDS.connected,
    { timeout: 30_000 },
  );
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await pressKey(toggle, "Enter");
  const line = tab.locator(`[data-integration-every="${id}"]`);
  const allow = line.locator('[data-integration-every-rule="allow"]');
  const row = async () =>
    (await page.evaluate(() => window.infinitary.integrations.list())).integrations.find(
      (entry) => entry.id === id,
    );
  const rules = async () => (await row())?.actions.map((action) => action.rule);
  const asked = (await rules())?.map(() => "ask");
  const seen = await row();
  const saved = approvalsFile(userData);

  await test.step("Enter arms the line for the connection the person saw", async () => {
    await pressKey(allow, "Enter");
    await expect(line.locator("[role=status]")).toHaveCount(1);
  });

  await test.step("the connection is replaced, and the arming goes with it", async () => {
    await page.evaluate(
      ([server, patch]) => window.infinitary.integrations.configure(server, patch),
      [id, { runs: other.runs, expected: seen?.runsRevision }] as const,
    );
    await expect.poll(async () => (await row())?.runsRevision).not.toBe(seen?.runsRevision);
    await expect(tab.locator(`[data-integration-row="${id}"]`)).toContainText(
      INTEGRATIONS_MCP_WORDS.connected,
      { timeout: 30_000 },
    );
    await expect(line.locator("[role=status]")).toHaveCount(0);
  });

  await test.step("the old press's own request is refused and no grant is saved", async () => {
    const refused = await page.evaluate(
      ([server, revision, digest]) =>
        window.infinitary.integrations.rules(server, "allow", revision, digest).then(
          () => "saved",
          (error: Error) => error.message,
        ),
      [id, seen?.runsRevision, seen?.actionsRevision] as const,
    );
    expect(refused).not.toBe("saved");
    // The current command with the digest the person saw: the roster read is what refuses it.
    const current = (await row())?.runsRevision;
    const stale = await page.evaluate(
      ([server, revision, digest]) =>
        window.infinitary.integrations.rules(server, "allow", revision, digest).then(
          () => "saved",
          (error: Error) => error.message,
        ),
      [id, current, seen?.actionsRevision] as const,
    );
    expect(stale).not.toBe("saved");
    expect(await rules()).toEqual(asked);
    expect(approvalsFile(userData)).toBe(saved);
  });

  await test.step("a press on the new connection only arms", async () => {
    await pressKey(allow, "Enter");
    await expect(line.locator("[role=status]")).toHaveCount(1);
    expect(await rules()).toEqual(asked);
    expect(approvalsFile(userData)).toBe(saved);
  });
});
