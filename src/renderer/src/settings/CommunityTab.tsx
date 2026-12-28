import * as m from "@shared/i18n/messages.generated";
import { DISCORD_INVITE_URL, STAR_PAGE_URL, X_PAGE_URL } from "@shared/releaseTracking";
import type React from "react";
import { useEffect, useState } from "react";
import { Button } from "../design";
import { TabStrip } from "../design/core/TabStrip";
import { openPage } from "./AddressLink";
import { CommunityAdded } from "./CommunityAdded";
import { CommunityLists } from "./CommunityLists";
import { CommunityMine } from "./CommunityMine";
import {
  COMMUNITY_TABS,
  type CommunityTabId,
  showCommunityTab,
  useCommunityTab,
} from "./communityTabs";
import { ROW_GAP, SettingRow } from "./settingRows";
import { useCommunity } from "./useCommunity";

/** The last answer this window read, so opening the tab again never shows the ask to someone who starred. */
let lastStarred = false;

const tabDomId = (tab: string) => `community-tab-${tab}`;
const panelDomId = (tab: string) => `community-panel-${tab}`;

/**
 * Settings → Community in tabs (docs/personal-panels.md, "In Community"):
 * Find, what other people share; Added, what this person took; Mine, what
 * they made; and the project's own pages.
 */
export function CommunityTab() {
  const community = useCommunity();
  const shown = useCommunityTab();
  const {
    readMine,
    find: { look },
  } = community;
  // What the person made or added may have changed since this page opened, with nothing telling the window.
  useEffect(() => {
    if (shown === "find") void look();
    if (shown === "mine") void readMine();
  }, [shown, look, readMine]);
  const tabs = [
    { id: "find", label: m.communityTabFind() },
    { id: "added", label: m.settingsAddedPanels() },
    { id: "mine", label: m.communityTabMine() },
    { id: "links", label: m.settingsCommunityGroup() },
  ] satisfies { id: CommunityTabId; label: string }[];
  const panel = (id: CommunityTabId, drawn: React.ReactNode) => (
    <div
      id={panelDomId(id)}
      role="tabpanel"
      aria-labelledby={tabDomId(id)}
      hidden={id !== shown}
      data-community-panel={id}
    >
      {drawn}
    </div>
  );
  return (
    <div data-community>
      <TabStrip
        label={m.panelSettingsCommunity()}
        tabs={tabs}
        chosen={shown}
        onChoose={(id) => {
          const tab = COMMUNITY_TABS.find((one) => one === id);
          if (tab) showCommunityTab(tab);
        }}
        tabId={tabDomId}
        panelId={panelDomId}
        data="community-tab"
      />
      <div style={{ marginTop: "var(--space-5)" }}>
        {panel("find", <CommunityLists community={community} />)}
        {panel("added", <CommunityAdded community={community} />)}
        {panel("mine", <CommunityMine community={community} />)}
        {panel("links", <CommunityLinks />)}
      </div>
    </div>
  );
}

/**
 * The project on GitHub with its star ask (docs/release-notes.md "The star
 * ask"), its Discord and its account on X. Each button opens a page in the
 * browser; the person stars the project there themselves, since GitHub
 * forbids automated starring.
 */
function CommunityLinks() {
  const [starred, setStarred] = useState(lastStarred);
  useEffect(() => {
    let live = true;
    void window.infinitary.star
      .get()
      .then((star) => {
        lastStarred = star.starred;
        if (live) setStarred(star.starred);
      })
      // A first mate's computer too old to answer, or out of reach, leaves the ask.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
      <SettingRow
        id="community-github"
        title={m.settingsCommunityGitHub()}
        description={starred ? m.settingsCommunityGitHubStarred() : m.settingsCommunityGitHubAsk()}
        control={<OpenPage url={STAR_PAGE_URL} name={m.settingsCommunityGitHubOpen()} />}
      />
      <SettingRow
        id="community-discord"
        title={m.settingsCommunityDiscord()}
        description={m.settingsCommunityDiscordLine()}
        control={<OpenPage url={DISCORD_INVITE_URL} name={m.settingsCommunityDiscordOpen()} />}
      />
      <SettingRow
        id="community-x"
        title={m.settingsCommunityX()}
        description={m.settingsCommunityXLine()}
        control={<OpenPage url={X_PAGE_URL} name={m.settingsCommunityXOpen()} />}
      />
    </div>
  );
}

/** Every button reads Open; `name` tells a screen reader which page it opens. */
function OpenPage({ url, name }: { url: string; name: string }) {
  return (
    <Button size="sm" variant="secondary" aria-label={name} onClick={() => openPage(url)}>
      {m.settingsCommunityOpen()}
    </Button>
  );
}
