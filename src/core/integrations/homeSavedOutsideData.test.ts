import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { KeptFilesStore } from "../tasks/keptFilesStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { OutsideReads } from ".";
import { startHomeSavedOutsideData } from "./homeSavedOutsideData";
import { leftCopiesOf } from "./leftCopies";

const DAY = 24 * 60 * 60 * 1000;
const COMPUTER = "mac-studio";

// INF-17915: "Google or X content past its days ... also goes from the long
// command output ... saved in live places ... also in working files kept
// longer than a week". What was saved before the pass read such files is
// named by no ledger, so the pass the app composes finds it by its tasks.
it("reads once the outputs of each task that can still hold some, those in kept working files here and on another computer and in a copy left there included", async () => {
  const paths = appPathsFor(join(scratchDir("infinitary-outputs-owed-"), "userData"));
  const db = openInMemoryDatabase();
  const tasks = new TaskService({ db, strict: true });
  const settings = new SettingsStore(db);
  const closedAt = Date.now();
  const readAt = closedAt - DAY;
  seedTask(tasks, { id: "t-live", title: "Answer Lena", status: "idle", deviceId: COMPUTER });
  for (const id of ["t-kept-there", "t-gone"])
    seedTask(tasks, { id, title: "File the invoice", status: "cancelled", deviceId: COMPUTER });
  seedTask(tasks, { id: "t-kept-here", title: "Send the invoice", status: "cancelled" });
  settings.setKeptFilesThere({
    [COMPUTER]: [{ task: "t-kept-there", key: "INV-3", closedAt, bytes: 4_096 }],
  });
  // Its copy there was read while that computer cleaned no outputs yet.
  const outsideReads = new OutsideReads(paths.integrationsDir);
  const left = leftCopiesOf(
    seedTask(tasks, {
      id: "t-moved",
      title: "Answer Priya",
      status: "idle",
      shape: {
        kind: "chore",
        away_copies: [{ from: COMPUTER, head: "0".repeat(40), at: readAt }],
      },
    }),
  );
  outsideReads.followLeft(left);
  for (const { key } of left) outsideReads.settle(key, closedAt);
  const temp = join(paths.crewmatesDir, "t-kept-here", "temp");
  const output = join("claude-501", "-work", "b0cd136b", "tasks", "b7k2x9qpd.output");
  mkdirSync(dirname(join(temp, output)), { recursive: true });
  const words = fencedAnswer("Payment is due by Nov 4.", {
    label: GOOGLE_DATA_FENCE,
    value: "8c70499a67b71008",
    at: readAt,
  });
  writeFileSync(join(temp, output), `Building the invoices.\n${words}\n42 invoices built.\n`);
  await new KeptFilesStore(paths.keptFilesDir, paths.worktreeTrashDir, () => {}).keepTemp(
    "t-kept-here",
    temp,
    { key: "INV-2", title: "Send the invoice", closedAt, at: closedAt, until: null },
  );

  const asked: string[] = [];
  let tick: () => unknown = () => {};
  startHomeSavedOutsideData({
    paths,
    outsideReads,
    tasks,
    settings,
    integrations: {
      kept: () => [{ label: GOOGLE_DATA_FENCE, ...GOOGLE_DATA_KEPT }],
      legacyCalls: () => [],
    },
    claudeLoginFolders: () => [],
    firstmate: { conversationBusy: () => false },
    supervisor: { sessions: { conversationBusy: () => false, conversationHeld: () => false } },
    placed: {
      cleaningOutputs: () => [COMPUTER],
      deleteOutside: async ({ id }: { id: string }) => {
        asked.push(id);
        return "changed";
      },
    },
    scheduleStore: { rewriteRuns: () => 0 },
    inbox: { rewritePending: () => 0 },
    panelOutside: { sweep: () => 0 },
    jobs: { runningOutputs: () => [] },
    ticker: {
      now: () => closedAt + 40 * DAY,
      register: (_name: string, _every: number, run: () => unknown) => {
        tick = run;
      },
    },
  } as unknown as Parameters<typeof startHomeSavedOutsideData>[0]);

  await tick();
  expect(asked.sort()).toEqual(["t-kept-there", "t-live", "t-moved"]);
  expect(readFileSync(join(paths.keptFilesDir, "INV-2", "temp", output), "utf8")).toBe(
    `Building the invoices.\n${outsideDataDeletedNote(GOOGLE_DATA_KEPT.what)}\n42 invoices built.\n`,
  );

  await tick();
  expect(asked).toHaveLength(3);
});
