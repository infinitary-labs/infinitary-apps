import * as m from "@shared/i18n/messages.generated";
import { DISCORD_INVITE_URL, STAR_PAGE_URL, X_PAGE_URL } from "@shared/releaseTracking";
import { useEffect, useState } from "react";
import { Button } from "../design";
import { CommunityLists } from "./CommunityLists";
import { ROW_GAP, SECTION_GAP, SectionLabel, SettingRow } from "./settingRows";

/** The last answer this window read, so opening the tab again never shows the ask to someone who starred. */
let lastStarred = false;

/**
 * Settings → Community: the runbooks and panels people share
 * (./CommunityLists.tsx), then the project on GitHub with its star ask
 * (docs/release-notes.md "The star ask"), its Discord and its account on X.
 * Each of those buttons opens a page in the browser; the person stars the
 * project there themselves, since GitHub forbids automated starring.
 */
export function CommunityTab() {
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
    <div data-community>
      <CommunityLists />
      <div style={{ marginTop: SECTION_GAP }}>
        <SectionLabel>{m.settingsCommunityGroup()}</SectionLabel>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
        <SettingRow
          id="community-github"
          title={m.settingsCommunityGitHub()}
          description={
            starred ? m.settingsCommunityGitHubStarred() : m.settingsCommunityGitHubAsk()
          }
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
    </div>
  );
}

/** Every button reads Open; `name` tells a screen reader which page it opens. */
function OpenPage({ url, name }: { url: string; name: string }) {
  return (
    <Button
      size="sm"
      variant="secondary"
      aria-label={name}
      onClick={() => void window.infinitary.app.openExternal(url).catch(() => {})}
    >
      {m.settingsCommunityOpen()}
    </Button>
  );
}
