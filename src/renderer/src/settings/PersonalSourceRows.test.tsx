import type { AccountView } from "@shared/accounts";
import { hereAs } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PersonalSourceRows } from "./PersonalSourceRows";

// A static render reads the shell store's first state, so a window of another computer is
// stood in for by the hook that names the first mate's computer there.
let viewOf: string | null = null;
vi.mock("../devices/useFirstMatePlace", () => ({
  useHereAs: () => (text: string) => hereAs(text, viewOf),
}));

const account = (over: Partial<AccountView>): AccountView =>
  ({
    id: "acct_1",
    providerId: "anthropic-claude",
    label: "Work",
    enabled: true,
    connected: true,
    ...over,
  }) as AccountView;

const render = (accounts: AccountView[]) =>
  renderToStaticMarkup(<PersonalSourceRows accounts={accounts} onSaved={() => {}} />);

/**
 * The choice under Global instructions and skills (docs/personal-resources.md,
 * "A folder for an account"): one row for each Claude account, each saying where
 * it reads from and offering the way back to Home only once a folder is chosen.
 */
describe("the personal source rows", () => {
  it("offers a row for each Claude account and none for another provider", () => {
    const markup = render([
      account({ id: "a", label: "Work" }),
      account({ id: "b", label: "Ops" }),
      account({ id: "c", label: "Codex plan", providerId: "openai-codex" }),
    ]);
    expect(markup).toContain(m.settingsSubscriptionsPersonalSourceTitle({ account: "Work" }));
    expect(markup).toContain(m.settingsSubscriptionsPersonalSourceTitle({ account: "Ops" }));
    expect(markup).not.toContain(
      m.settingsSubscriptionsPersonalSourceTitle({ account: "Codex plan" }),
    );
  });

  it("says an account reads from Home until it has a folder, and then from the folder, once", () => {
    expect(render([account({})])).toContain(
      m.settingsSubscriptionsPersonalSourceReading({
        source: m.settingsSubscriptionsPersonalSourceHome(),
      }),
    );
    const markup = render([account({ personalSource: "/srv/claude-ops" })]);
    expect(markup).toContain(
      m.settingsSubscriptionsPersonalSourceReading({ source: "/srv/claude-ops" }),
    );
    expect(markup.split("/srv/claude-ops")).toHaveLength(2);
  });

  it("explains the choice once above all the rows, and each row offers one way to change it", () => {
    const markup = render([
      account({ id: "a", label: "Work" }),
      account({ id: "b", label: "Ops", personalSource: "/srv/claude-ops" }),
    ]);
    expect(markup.split(m.settingsSubscriptionsPersonalSourceDescription())).toHaveLength(2);
    for (const label of ["Work", "Ops"])
      expect(markup).toContain(
        `aria-label="${m.settingsSubscriptionsPersonalSourceChangeLabel({ account: label })}"`,
      );
    // The folder form opens on Change, so a closed row holds no field and no Use Home button.
    expect(markup).not.toContain("<input");
    expect(markup).not.toContain(m.settingsSubscriptionsPersonalSourceUseHome());
  });

  it("names the first mate's computer in a window of another computer, where the path is read", () => {
    expect(render([account({})])).toContain(m.placeThisComputer());
    viewOf = "Studio";
    const markup = render([account({})]);
    expect(markup).not.toContain(m.placeThisComputer());
    expect(markup.split("Studio").length - 1).toBe(2);
    viewOf = null;
  });

  it("shows nothing when no Claude account is set up", () => {
    expect(render([account({ providerId: "openai-codex" })])).toBe("");
  });
});
