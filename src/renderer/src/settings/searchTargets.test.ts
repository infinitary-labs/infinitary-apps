import { setCurrentLanguage } from "@shared/i18n/current";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, describe, expect, it } from "vitest";
import { settingSearchRows } from "./searchTargets";

const desktop = {
  remote: false,
  dock: true,
  material: true,
  byCommand: false,
  projectsShown: false,
  crewGrouped: false,
  watched: false,
  tmux: false,
  overlay: false,
  localSeat: false,
  contribution: false,
  channelChoice: false,
  homeResets: false,
  homeUpdates: false,
  shownSections: [
    "general",
    "appearance",
    "keyboard",
    "projects",
    "subscriptions",
    "integrations",
    "runbooks",
  ],
  renderedSections: [
    "general",
    "appearance",
    "keyboard",
    "projects",
    "subscriptions",
    "integrations",
    "runbooks",
  ],
  inbox: false,
  outsideData: false,
  outsideWords: [],
  usageConnection: true,
  homeUpdate: true,
};
const search = (query: string) => settingSearchRows(query, desktop);

afterEach(() => setCurrentLanguage("en"));

describe("setting search (captain's settings search request)", () => {
  it("finds the requested settings with their sections", () => {
    expect(search("summarize").map((row) => [row.setting.id, row.panel])).toContainEqual([
      "summary-point",
      m.panelSettingsIntelligence(),
    ]);
    expect(search("theme").map((row) => [row.setting.id, row.panel])).toContainEqual([
      "theme",
      m.panelSettingsAppearance(),
    ]);
    expect(search("spending limit").map((row) => row.setting.id)).toContain("cost-limit");
    expect(search("spending unrelated")).toEqual([]);
  });

  it("finds translated and English aliases in another language", () => {
    setCurrentLanguage("de");
    expect(search("Ausgabenlimit").map((row) => row.setting.id)).toContain("cost-limit");
    expect(search("spending limit").map((row) => row.setting.id)).toContain("cost-limit");
  });

  it("finds fixed row wording (maintainer review)", () => {
    expect(search("First mate model and account").map((row) => row.setting.id)).toContain(
      "firstmate-model",
    );
    expect(
      settingSearchRows("Delete Google content", {
        ...desktop,
        outsideData: true,
        outsideWords: ["Google content"],
      }).map((row) => row.setting.id),
    ).toContain("delete-outside-data");
    expect(
      settingSearchRows("Infinitary on", { ...desktop, remote: true, homeUpdates: true }).map(
        (row) => row.setting.id,
      ),
    ).toContain("home-update");
  });

  it("does not offer rows whose availability reads failed (maintainer review)", () => {
    expect(
      settingSearchRows("usage reporting", { ...desktop, usageConnection: false }).map(
        (row) => row.setting.id,
      ),
    ).not.toContain("usage-connection");
    expect(
      settingSearchRows("Infinitary on", {
        ...desktop,
        remote: true,
        homeUpdates: true,
        homeUpdate: false,
      }).map((row) => row.setting.id),
    ).not.toContain("home-update");
  });

  it("does not offer settings absent for the current computer", () => {
    expect(
      settingSearchRows("spending limit", {
        ...desktop,
        remote: true,
        renderedSections: ["appearance", "keyboard"],
      }),
    ).toEqual([]);
    expect(
      settingSearchRows("theme", {
        ...desktop,
        remote: true,
        renderedSections: ["appearance", "keyboard"],
      }).map((row) => row.setting.id),
    ).toContain("theme");
    expect(search("inbox notes").map((row) => row.setting.id)).not.toContain("delete-inbox-notes");
    expect(
      settingSearchRows("inbox notes", { ...desktop, inbox: true }).map((row) => row.setting.id),
    ).toContain("delete-inbox-notes");
    expect(
      settingSearchRows("runbooks folder", { ...desktop, remote: true }).map(
        (row) => row.setting.id,
      ),
    ).toContain("runbooks-folder");
    expect(search("dock").map((row) => row.setting.id)).toContain("show-in-dock");
    expect(
      settingSearchRows("dock", { ...desktop, remote: true }).map((row) => row.setting.id),
    ).not.toContain("show-in-dock");
    expect(search("prefix").map((row) => row.setting.id)).not.toContain("keyboard-prefix");
    expect(
      settingSearchRows("prefix", { ...desktop, tmux: true }).map((row) => row.setting.id),
    ).toContain("keyboard-prefix");
    expect(
      settingSearchRows("window wash", { ...desktop, material: false }).map(
        (row) => row.setting.id,
      ),
    ).not.toContain("window-wash");
    expect(search("window wash").map((row) => row.setting.id)).toContain("window-wash");
  });
});
