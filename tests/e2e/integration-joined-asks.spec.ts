import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  ASK_ROW_WORDS,
  INTEGRATION_APPROVAL_WORDS,
  integrationApprovalsTitle,
  NOT_ALLOWED_WHY,
} from "../../src/shared/integrations";
import { type NotesBook, toolCallNote } from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody, panelBody } from "./frames";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedPersonalWorkspace } from "./personalFixtures";
import { regionShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  CLUB_DESK_CALLS,
  CLUB_DESK_CHANGED,
  CLUB_DESK_CHANGED_LINE,
  CLUB_DESK_CREW_MARKER,
  CLUB_DESK_JOINS,
  CLUB_DESK_MARKERS,
  CLUB_DESK_NAME,
  CLUB_DESK_NESTED,
  CLUB_DESK_NINE,
  CLUB_DESK_REFUSES,
  CLUB_DESK_TOOLS,
  type ClubDeskSeen,
  clubDeskFirstmate,
} from "./scenarios/clubDesk";
import { crewmateCallsInTurn, type StandInCall } from "./scenarios/mcpNotes";
import { cardScroller, showCard, shownCard, stageAtRest } from "./stack";
import { pressKey, pressWindowKey, untilFocused } from "./windowKeys";

/**
 * INF-18817's approved plan, "one approval card for waiting actions of any
 * kind" (docs/integrations.md, "The rules"): the captain's "this solution
 * needs to be generic and can cover other approvals as well".
 *
 * - Promised result: calls of several shapes on one connection wait on one
 *   card, a made-up tool with nested fields among them; one that arrives
 *   while the card is read joins last, tagged and ticked, and leaves the
 *   unticked row, the opened text and the reading place as they were; a
 *   press on the card as it stood before runs nothing; ⌘1 runs the ticked
 *   rows once each, oldest first, past one the server refuses, and the
 *   first mate hears once. A changed call's earlier version never runs. A
 *   crewmate and a panel get the same one card. A stop, with the card up or
 *   while the first call runs, runs no row twice.
 * - Data: the stand-in server (`tests/helpers/mcpStandIn.ts`) as a program
 *   on this computer, writing each call it gets into this test's file.
 * - Completion signal: that file, the card's own rows, and the wakes the
 *   scripted first mate was served.
 * - Platform prerequisites: Node running the stand-in; nothing leaves this
 *   computer.
 * - Shared resources: none.
 */

const STAND_IN = join(process.cwd(), "tests", "helpers", "mcpStandIn.ts");
const PANEL = "club-desk";
let EVIDENCE = "";
test.beforeEach(() => {
  EVIDENCE = test.info().outputPath("evidence");
  mkdirSync(EVIDENCE, { recursive: true });
});

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

/** The desk's file, and what it was asked to do so far, oldest first. */
function clubDesk(facts: Pick<NotesBook, "refuses" | "hangs"> = {}) {
  const file = join(scratchDir("infinitary-club-desk-"), "desk.json");
  const book: NotesBook = { notes: [], tools: [...CLUB_DESK_TOOLS], ...facts };
  writeFileSync(file, JSON.stringify(book));
  return {
    runs: `'${process.execPath}' '${STAND_IN}' stdio modern '${file}'`,
    asked: (): string[] => (JSON.parse(readFileSync(file, "utf8")) as NotesBook).notes,
  };
}

const addDesk = (page: Page, runs: string) =>
  page.evaluate((server) => window.infinitary.integrations.addMcp(server), {
    name: CLUB_DESK_NAME,
    runs,
  });
const noted = ({ action, input }: StandInCall) => toolCallNote(action, input);
const approvals = (page: Page) =>
  page.evaluate(async () =>
    (await window.infinitary.cards.list()).filter((card) => card.id.startsWith("integration-ask-")),
  );
const rowsOf = (page: Page, count: number) =>
  cardBody(page, integrationApprovalsTitle(count, CLUB_DESK_NAME)).locator("[data-inf-ask-row]");

/** The one card listing `count` calls, shown, once every call reached it. */
async function oneCard(page: Page, count: number) {
  const title = integrationApprovalsTitle(count, CLUB_DESK_NAME);
  await expect
    .poll(async () => (await approvals(page)).map((card) => card.title), { timeout: 120_000 })
    .toEqual([title]);
  await showCard(page, title);
  await expect(rowsOf(page, count)).toHaveCount(count);
  return shownCard(page, title);
}


const settledCards = async (page: Page, count: number) => {
  await expect.poll(async () => (await approvals(page)).length, { timeout: 180_000 }).toBeGreaterThanOrEqual(count);
  await stageAtRest(page);
  const list = await approvals(page);
  writeFileSync(join(EVIDENCE, "cards.txt"), list.map((card) => card.title).join("\n"));
  return list;
};

test("before: the first mate's nine calls", async () => {
  test.setTimeout(300_000);
  const desk = clubDesk();
  const seen: ClubDeskSeen = { wakes: [] };
  launched = await launchApp({ withMockProvider: true, scenarios: [clubDeskFirstmate(seen)] });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 860 });
  await addDesk(page, desk.runs);
  await askFirstmate(page, CLUB_DESK_MARKERS.eight, 120_000);
  await askFirstmate(page, CLUB_DESK_MARKERS.ninth, 90_000);
  const list = await settledCards(page, 9);
  await windowShot(page, join(EVIDENCE, "nine-calls-before.png"));
  const title = list[0]?.title ?? "";
  await windowShot(page, join(EVIDENCE, "nine-calls-before-2.png"));
  await showCard(page, title).catch(() => {});
  await windowShot(page, join(EVIDENCE, "nine-calls-before-card.png"));
});

test("before: a crewmate's nine calls", async () => {
  test.setTimeout(420_000);
  const desk = clubDesk();
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [crewmateCallsInTurn({ marker: CLUB_DESK_CREW_MARKER, name: CLUB_DESK_NAME, calls: CLUB_DESK_NINE })],
  });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 860 });
  await addDesk(page, desk.runs);
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${CLUB_DESK_CREW_MARKER}`);
  await input.press("Enter");
  const title = integrationApprovalsTitle(8, CLUB_DESK_NAME);
  await expect.poll(async () => (await approvals(page)).map((card) => card.title), { timeout: 240_000 }).toContain(title);
  await showCard(page, title);
  await stageAtRest(page);
  await regionShot(shownCard(page, title), join(EVIDENCE, "crewmate-nine-before.png"));
  await windowShot(page, join(EVIDENCE, "crewmate-nine-before-window.png"));
});

test("before: a panel's nine calls", async () => {
  test.setTimeout(240_000);
  const desk = clubDesk();
  const userDataDir = scratchDir("infinitary-club-desk-panel-");
  seedPersonalWorkspace(userDataDir, join(process.cwd(), "tests", "fixtures", "personal-integrations", PANEL), PANEL);
  launched = await launchApp({ userDataDir, withMockProvider: true });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 860 });
  await addDesk(page, desk.runs);
  await pressKey(panelBody(page, PANEL).getByRole("button", { name: "Get ready" }), "Enter");
  await settledCards(page, 9);
  await windowShot(page, join(EVIDENCE, "panel-nine-before.png"));
});
