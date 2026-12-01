import { currentLanguage, inLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";
import { commandMatches } from "../app/commandRows";

export type SettingSearchContext = {
  remote: boolean;
  dock: boolean;
  material: boolean;
  byCommand: boolean;
  projectsShown: boolean;
  crewGrouped: boolean;
  watched: boolean;
  tmux: boolean;
  overlay: boolean;
  localSeat: boolean;
  contribution: boolean;
  channelChoice: boolean;
  homeResets: boolean;
  homeUpdates: boolean;
  shownSections: readonly string[];
  renderedSections: readonly string[];
  inbox: boolean;
  outsideData: boolean;
  outsideWords: readonly string[];
  usageConnection: boolean;
  homeUpdate: boolean;
};

export type SettingSearchTarget = {
  id: string;
  section: string;
  label: () => string;
  sectionLabel: () => string;
  searchWords?: () => readonly string[];
  offered?: (context: SettingSearchContext) => boolean;
};

export const SETTING_SEARCH_TARGETS: readonly SettingSearchTarget[] = [
  {
    id: "stop-command",
    section: "general",
    label: m.settingsCommandStopTitle,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => c.byCommand,
  },
  {
    id: "start-at-login",
    section: "general",
    label: m.settingsGeneralStartAtLogin,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => !c.remote,
  },
  {
    id: "show-in-dock",
    section: "general",
    label: m.settingsGeneralShowInDock,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => !c.remote && c.dock,
  },
  {
    id: "your-panels",
    section: "general",
    label: m.settingsGeneralYourPanels,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => !c.remote,
  },
  {
    id: "notifications",
    section: "general",
    label: m.settingsGeneralNotify,
    sectionLabel: m.panelSettingsGeneral,
  },
  {
    id: "dictation",
    section: "general",
    label: m.settingsGeneralDictation,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => !c.remote,
  },
  {
    id: "purge-task-data",
    section: "general",
    label: m.settingsGeneralPurge,
    sectionLabel: m.panelSettingsGeneral,
  },
  {
    id: "reset-infinitary",
    section: "general",
    label: m.settingsGeneralReset,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => !c.remote || c.homeResets,
  },
  {
    id: "diagnostics",
    section: "general",
    label: m.settingsSharingDiagnostics,
    sectionLabel: m.panelSettingsGeneral,
  },
  {
    id: "contribution",
    section: "general",
    label: m.settingsSharingContribution,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => c.contribution,
  },
  {
    id: "local-seat",
    section: "general",
    label: m.settingsLocalSeatRun,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => c.localSeat,
  },
  {
    id: "local-seat-url",
    section: "general",
    label: m.settingsLocalSeatEndpoint,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => c.localSeat,
  },
  {
    id: "local-seat-model",
    section: "general",
    label: m.settingsLocalSeatModel,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => c.localSeat,
  },
  {
    id: "version",
    section: "general",
    label: m.settingsVersionTitle,
    sectionLabel: m.panelSettingsGeneral,
  },
  {
    id: "update-channel",
    section: "general",
    label: m.settingsUpdateChannelSearchLabel,
    sectionLabel: m.panelSettingsGeneral,
    offered: (c) => c.channelChoice,
  },
  {
    id: "home-update",
    section: "general",
    label: m.settingsHomeUpdateSearchLabel,
    sectionLabel: m.panelSettingsGeneral,
    searchWords: () => [m.viewHomeUpdateRow({ name: "" })],
    offered: (c) => c.remote && c.homeUpdates && c.homeUpdate,
  },
  {
    id: "size",
    section: "appearance",
    label: m.settingsAppearanceSize,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "default-card-size",
    section: "appearance",
    label: m.settingsAppearanceCardSize,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "keep-cards-maximized",
    section: "appearance",
    label: m.settingsAppearanceKeepMaximized,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "crew-model-names",
    section: "appearance",
    label: m.settingsAppearanceCrewModelNames,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "crew-grouping",
    section: "appearance",
    label: m.settingsAppearanceCrewGrouping,
    sectionLabel: m.panelSettingsAppearance,
    offered: (c) => c.projectsShown || c.crewGrouped,
  },
  {
    id: "window-wash",
    section: "appearance",
    label: m.settingsAppearanceWash,
    sectionLabel: m.panelSettingsAppearance,
    offered: (c) => c.material,
  },
  {
    id: "theme",
    section: "appearance",
    label: m.settingsAppearanceTheme,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "font-app",
    section: "appearance",
    label: m.settingsFontApp,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "font-reading",
    section: "appearance",
    label: m.settingsFontReading,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "font-code",
    section: "appearance",
    label: m.settingsFontCode,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "language",
    section: "appearance",
    label: m.settingsLanguage,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "ambient-music",
    section: "appearance",
    label: m.settingsSoundAmbientMusic,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "ambient-style",
    section: "appearance",
    label: m.settingsSoundStyle,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "ambient-own",
    section: "appearance",
    label: m.settingsSoundOwn,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "ambient-volume",
    section: "appearance",
    label: m.settingsSoundVolume,
    sectionLabel: m.panelSettingsAppearance,
  },
  {
    id: "ambient-away",
    section: "appearance",
    label: m.settingsSoundPauseWhenAway,
    sectionLabel: m.panelSettingsAppearance,
    offered: (c) => c.watched,
  },
  {
    id: "keyboard-preset",
    section: "keyboard",
    label: m.settingsKeyboardPreset,
    sectionLabel: m.panelSettingsKeyboard,
  },
  {
    id: "keyboard-prefix",
    section: "keyboard",
    label: m.settingsKeyboardPrefix,
    sectionLabel: m.panelSettingsKeyboard,
    offered: (c) => c.tmux,
  },
  {
    id: "keyboard-reminders",
    section: "keyboard",
    label: m.settingsKeyboardReminders,
    sectionLabel: m.panelSettingsKeyboard,
  },
  {
    id: "keyboard-card-overlay",
    section: "keyboard",
    label: m.settingsKeyboardCardOverlay,
    sectionLabel: m.panelSettingsKeyboard,
    offered: (c) => c.overlay,
  },
  {
    id: "projects-folder",
    section: "projects",
    label: m.settingsProjectsFolderLine,
    sectionLabel: m.panelSettingsProjects,
  },
  {
    id: "firstmate-model",
    section: "subscriptions",
    label: m.settingsGeneralFirstMateModel,
    sectionLabel: m.panelSettingsIntelligence,
    searchWords: () => [m.settingsGeneralFirstMateModelAccount()],
  },
  {
    id: "cost-limit",
    section: "subscriptions",
    label: m.settingsCostLimitTitle,
    sectionLabel: m.panelSettingsIntelligence,
    searchWords: () => [m.settingsCostLimitSearchWords()],
  },
  {
    id: "summary-point",
    section: "subscriptions",
    label: m.settingsSummaryPointTitle,
    sectionLabel: m.panelSettingsIntelligence,
  },
  {
    id: "personal-resources",
    section: "subscriptions",
    label: m.settingsSubscriptionsPersonalResourcesTitle,
    sectionLabel: m.panelSettingsIntelligence,
  },
  {
    id: "usage-connection",
    section: "subscriptions",
    label: m.settingsUsageConnectionTitle,
    sectionLabel: m.panelSettingsIntelligence,
    offered: (c) => c.usageConnection,
  },
  {
    id: "delete-inbox-notes",
    section: "integrations",
    label: m.settingsInboxDeleteSearchLabel,
    sectionLabel: m.panelSettingsIntegrations,
    offered: (c) => c.inbox,
  },
  {
    id: "delete-outside-data",
    section: "integrations",
    label: m.settingsOutsideDataSearchLabel,
    sectionLabel: m.panelSettingsIntegrations,
    offered: (c) => c.outsideData,
  },
  {
    id: "runbooks-folder",
    section: "runbooks",
    label: m.settingsRunbooksFolder,
    sectionLabel: m.panelSettingsRunbooks,
  },
];

export function settingSearchRows(query: string, context: SettingSearchContext) {
  if (!query.trim()) return [];
  return SETTING_SEARCH_TARGETS.flatMap((target) => {
    if (!context.shownSections.includes(target.section)) return [];
    if (!context.renderedSections.includes(target.section) && target.id !== "home-update")
      return [];
    if (target.offered && !target.offered(context)) return [];
    const label = target.label();
    const panel = target.sectionLabel();
    const words = [
      panel,
      ...(target.searchWords?.() ?? []),
      ...(target.id === "delete-outside-data" ? context.outsideWords : []),
    ];
    if (currentLanguage() !== SOURCE_LANGUAGE) {
      words.push(
        ...inLanguage(SOURCE_LANGUAGE, () => [
          target.label(),
          target.sectionLabel(),
          ...(target.searchWords?.() ?? []),
        ]),
      );
    }
    return commandMatches(label, query, words)
      ? [
          {
            id: `setting:${target.section}/${target.id}`,
            label,
            panel,
            keys: undefined,
            refusal: null,
            setting: target,
          },
        ]
      : [];
  });
}
