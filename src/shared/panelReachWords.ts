import { formatList } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";
import { sentenceCase } from "./i18n/said.ts";
import type { PanelChangeName } from "./panelChanges.ts";
import { type ReadMessage, readsNamed } from "./vocabulary.ts";

/**
 * What a panel reads and changes, in the reader's language, for an item's page in Community, which
 * the phone's Settings script builds too. Each message is called by its own function: `wordSaid`
 * finds one by its name, which would keep every message in every language in that script
 * (docs/i18n/bundles-without-the-table.md). A consent card saves the same words as facts
 * (`readsSaid`, `panelChangeLabel`).
 */

const READS: Readonly<Record<ReadMessage, () => string>> = {
  panelReadsAllowance: m.panelReadsAllowance,
  panelReadsTasks: m.panelReadsTasks,
  panelReadsTaskDetail: m.panelReadsTaskDetail,
  panelReadsClosedTasks: m.panelReadsClosedTasks,
  panelReadsTaskAsks: m.panelReadsTaskAsks,
  panelReadsActivity: m.panelReadsActivity,
  panelReadsPullRequests: m.panelReadsPullRequests,
  panelReadsAutomations: m.panelReadsAutomations,
  panelReadsKeptJobs: m.panelReadsKeptJobs,
  batchesReadWords: m.batchesReadWords,
  panelReadsKnowledgeCollections: m.panelReadsKnowledgeCollections,
  panelReadsKnowledgeGraph: m.panelReadsKnowledgeGraph,
  panelReadsKnowledgeIdeas: m.panelReadsKnowledgeIdeas,
  panelReadsKnowledgeFindings: m.panelReadsKnowledgeFindings,
  panelReadsKnowledgeEntries: m.panelReadsKnowledgeEntries,
  panelReadsDirections: m.panelReadsDirections,
  panelReadsDirectionHistory: m.panelReadsDirectionHistory,
  panelReadsSettings: m.panelReadsSettings,
  panelViewDataVersion: m.panelViewDataVersion,
  panelViewTaskEvents: m.panelViewTaskEvents,
  panelViewUsage: m.panelViewUsage,
  panelViewRouting: m.panelViewRouting,
  panelViewProjects: m.panelViewProjects,
  panelViewProjectSetups: m.panelViewProjectSetups,
  panelViewCards: m.panelViewCards,
  panelViewCardAnswers: m.panelViewCardAnswers,
  panelViewCardThreads: m.panelViewCardThreads,
  panelViewCaptainMessages: m.panelViewCaptainMessages,
};

const CHANGES: Readonly<Record<PanelChangeName, () => string>> = {
  "project-settings": m.panelChangeProjectSettings,
  "project-move": m.panelChangeProjectMove,
  "project-name": m.panelChangeProjectName,
  "project-runs-on": m.panelChangeProjectRunsOn,
  "device-rename": m.panelChangeDeviceRename,
  "device-hours": m.panelChangeDeviceHours,
  theme: m.panelChangeTheme,
  font: m.panelChangeFont,
  panel: m.panelChangePanel,
  "voice-model": m.panelChangeVoiceModel,
  "show-whats-new": m.panelChangeShowWhatsNew,
  "start-at-login": m.panelChangeStartAtLogin,
  "show-in-dock": m.panelChangeShowInDock,
  "release-page": m.panelChangeReleasePage,
  "integration-settings": m.panelChangeIntegrationSettings,
  "integration-check": m.panelChangeIntegrationCheck,
  dictation: m.panelChangeDictation,
  "firstmate-model": m.panelChangeFirstmateModel,
  "firstmate-account": m.panelChangeFirstmateAccount,
  "crew-slots": m.panelChangeCrewSlots,
  "crew-speed": m.panelChangeCrewSpeed,
  "crew-reasoning": m.panelChangeCrewReasoning,
  "crew-slots-reset": m.panelChangeCrewSlotsReset,
  "model-pins": m.panelChangeModelPins,
  "decision-model": m.panelChangeDecisionModel,
  "live-voice-style": m.panelChangeLiveVoiceStyle,
  "refresh-usage": m.panelChangeRefreshUsage,
  "account-rename": m.panelChangeAccountRename,
  "account-pause": m.panelChangeAccountPause,
  "account-prefer": m.panelChangeAccountPrefer,
  "account-use-on": m.panelChangeAccountUseOn,
  "projects-folder": m.panelChangeProjectsFolder,
  "custom-connection-file": m.panelChangeCustomConnectionFile,
  "project-batch-answer": m.panelChangeProjectBatchAnswer,
  "project-batch-control": m.panelChangeProjectBatchControl,
  "cost-limit": m.panelChangeCostLimit,
  "summary-point": m.panelChangeSummaryPoint,
  notifications: m.panelChangeNotifications,
  runbook: m.panelChangeRunbook,
  "runbook-copy": m.panelChangeRunbookCopy,
  "personal-resources": m.panelChangePersonalResources,
  "window-wash": m.panelChangeWindowWash,
  "window-size": m.panelChangeWindowSize,
  "crew-model-names": m.panelChangeCrewModelNames,
  "crew-labels": m.panelChangeCrewLabels,
  "crew-grouping": m.panelChangeCrewGrouping,
  "side-by-side-views": m.panelChangeSideBySideViews,
  "card-view": m.panelChangeCardView,
  "ambient-music": m.panelChangeAmbientMusic,
  "ambient-own-style": m.panelChangeAmbientOwnStyle,
  "ambient-away": m.panelChangeAmbientAway,
  "card-size": m.panelChangeCardSize,
  language: m.panelChangeLanguage,
  "usage-unit": m.panelChangeUsageUnit,
  "panel-collapse": m.panelChangePanelCollapse,
  "automation-edit": m.panelChangeAutomationEdit,
  "automation-state": m.panelChangeAutomationState,
  "automation-pause-all": m.panelChangeAutomationPauseAll,
  "update-channel": m.panelChangeUpdateChannel,
  "update-check": m.panelChangeUpdateCheck,
  "models-check": m.panelChangeModelsCheck,
  "inbox-link": m.panelChangeInboxLink,
  "decision-use-off": m.panelChangeDecisionUseOff,
  "private-site-remove": m.panelChangePrivateSiteRemove,
  "device-keep": m.panelChangeDeviceKeep,
  "home-move-cancel": m.panelChangeHomeMoveCancel,
  "copy-stop": m.panelChangeCopyStop,
  "device-fix-work": m.panelChangeDeviceFixWork,
  "device-try-again": m.panelChangeDeviceTryAgain,
  "kept-job-check": m.panelChangeKeptJobCheck,
};

/** `readsSaid` as a line of its own; undefined when a panel reads nothing. */
export function readsWords(reads: readonly string[], views: readonly string[]): string | undefined {
  const named = readsNamed(reads, views);
  if (named.length === 0) return undefined;
  return sentenceCase(
    formatList(named.map((read) => (typeof read === "string" ? READS[read]() : read.name))),
  );
}

/** The settings a panel may change, each by its `panelChangeLabel`. */
export const changesWords = (names: readonly PanelChangeName[]): string =>
  formatList(names.map((name) => CHANGES[name]()));
