import type { JobManager } from "../jobs/jobManager";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { FirstmateAgent } from "../orchestrator/firstmateAgent";
import { TICK_PERIOD_MS, type Ticker } from "../orchestrator/ticker";
import type { PanelOutsideData } from "../personal/panelOutsideData";
import type { PlacedSessions } from "../placed/placedSessions";
import type { InboxStore } from "../storage/inboxStore";
import type { ScheduleStore } from "../storage/scheduleStore";
import type { SettingsStore } from "../storage/settingsStore";
import { readKeptIndex } from "../tasks/keptFilesFolder";
import type { TaskService } from "../tasks/taskService";
import { FIRSTMATE_READER } from "./outsideReads";
import { OverflowWords } from "./overflowWords";
import { SavedOutsideData, type SavedOutsideDataOptions } from "./savedOutsideData";
import type { IntegrationsService } from "./service";

/** A closed task's files go a week after its close, by a pass that runs each hour (docs/task-retention.md). */
const FILES_GONE_MS = 8 * 24 * 60 * 60 * 1000;

export function startHomeSavedOutsideData({
  paths,
  outsideReads,
  panelOutside,
  tasks,
  integrations,
  claudeLoginFolders,
  settings,
  firstmate,
  supervisor,
  placed,
  setAside,
  scheduleStore,
  inbox,
  jobs,
  ticker,
}: {
  paths: SavedOutsideDataOptions["paths"];
  outsideReads: SavedOutsideDataOptions["reads"];
  panelOutside: PanelOutsideData;
  tasks: Pick<
    TaskService,
    | "get"
    | "list"
    | "listClosedRetentionFields"
    | "retentionFields"
    | "heldByLiveWork"
    | "withLeftCopies"
    | "liveOrClosedSinceIds"
  >;
  integrations: Pick<IntegrationsService, "kept" | "legacyCalls">;
  claudeLoginFolders: SavedOutsideDataOptions["claudeConfigDirs"];
  settings: Pick<
    SettingsStore,
    "getFirstmateClaudeSession" | "getFirstmateSessionFile" | "getKeptFilesThere"
  >;
  firstmate: Pick<FirstmateAgent, "conversationBusy" | "releaseConversation" | "conversationHeld">;
  supervisor: Pick<CrewSupervisor, "sessions">;
  placed: Pick<PlacedSessions, "deleteOutside" | "cleaningOutputs">;
  setAside: SavedOutsideDataOptions["setAside"];
  scheduleStore: Pick<ScheduleStore, "rewriteRuns">;
  inbox: Pick<InboxStore, "rewritePending">;
  jobs: Pick<JobManager, "runningOutputs">;
  ticker: Pick<Ticker, "now" | "register">;
}): SavedOutsideData {
  const log = (line: string) => console.warn(`[infinitary] ${line}`);
  // Words from outside go once past their days, or now on the captain's delete or Google's removal
  // (docs/task-retention.md, "Words from outside"); a conversation is rewritten only between turns.
  const savedOutsideData = new SavedOutsideData({
    paths,
    reads: outsideReads,
    panels: panelOutside,
    task: (id) => tasks.get(id),
    tasksWithLeftCopies: () => tasks.withLeftCopies(),
    tasks: () => tasks.list(),
    openTasks: () => tasks.liveOrClosedSinceIds(Number.POSITIVE_INFINITY),
    kept: () => integrations.kept(),
    legacy: () => integrations.legacyCalls(),
    claudeConfigDirs: claudeLoginFolders,
    firstmateClaudeSessions: () => {
      const current = settings.getFirstmateClaudeSession();
      return current ? [current] : [];
    },
    firstmateSessionFile: () => settings.getFirstmateSessionFile() ?? undefined,
    conversations: {
      busy: (reader) =>
        reader === FIRSTMATE_READER
          ? firstmate.conversationBusy()
          : supervisor.sessions.conversationBusy(reader),
      release: (reader) =>
        reader === FIRSTMATE_READER
          ? firstmate.releaseConversation()
          : supervisor.sessions.releaseConversation(reader),
      held: (reader) =>
        reader === FIRSTMATE_READER
          ? firstmate.conversationHeld()
          : supervisor.sessions.conversationHeld(reader),
    },
    // A crewmate on a computer that runs work: replaced there, by that computer.
    placed: (record, due, files, filesOnly) => placed.deleteOutside(record, due, files, filesOnly),
    runs: { rewrite: (scrub) => scheduleStore.rewriteRuns(scrub) },
    inbox: { rewrite: (scrub) => inbox.rewritePending(scrub) },
    setAside,
    overflow: new OverflowWords({
      dir: paths.overflowDir,
      reads: outsideReads,
      running: () => jobs.runningOutputs(),
      now: ticker.now,
      log,
    }),
    running: (reader) => jobs.runningOutputs(reader),
    outputs: {
      computers: () => ["", ...placed.cleaningOutputs()],
      tasks: () => {
        const here = [...readKeptIndex(paths.keptFilesDir).values()].map(({ taskId }) => taskId);
        const there = Object.values(settings.getKeptFilesThere()).flatMap((kept) =>
          kept.map(({ task }) => task),
        );
        // Every live task is held by itself.
        return [
          ...tasks.listClosedRetentionFields(ticker.now() - FILES_GONE_MS, null),
          ...tasks.retentionFields([...new Set([...here, ...there, ...tasks.heldByLiveWork()])]),
        ];
      },
    },
    now: ticker.now,
    log,
  });
  ticker.register("outside-data", TICK_PERIOD_MS, () => savedOutsideData.sweep());
  return savedOutsideData;
}
