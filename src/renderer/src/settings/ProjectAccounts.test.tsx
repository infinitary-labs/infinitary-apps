import type { AccountView } from "@shared/accounts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectAccounts } from "./ProjectAccounts";

/**
 * The project page's Account row (docs/subscriptions-tab.md, "A project's
 * Account"): a native select, so the keyboard reaches and sets it, whose
 * choices are Any account its Use on allows and one Only choice for each
 * account whose Use on includes the project.
 */
const account = (id: string, label: string, extra: Partial<AccountView> = {}): AccountView => ({
  id,
  providerId: "anthropic-claude",
  kind: "subscription_oauth",
  label,
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
  ...extra,
});

const rows = vi.hoisted(() => ({ own: [] as AccountView[], ownLoaded: true }));
vi.mock("./useProjectAccountRows", () => ({
  useProjectAccountRows: () => ({ own: rows.own, ownLoaded: rows.ownLoaded, computers: [] }),
}));

describe("the project page's Account row", () => {
  beforeEach(() => {
    rows.ownLoaded = true;
  });

  it("offers Any account and Only for each account that includes the project", () => {
    rows.own = [account("acct_a", "Work"), account("acct_b", "Studio", { useOn: ["proj-other"] })];
    const markup = renderToStaticMarkup(<ProjectAccounts projectId="proj-p" />);
    expect(markup).toContain("<select");
    expect(markup).toContain(">Any account its Use on allows</option>");
    expect(markup).toContain(">Only Claude Work</option>");
    expect(markup).not.toContain("Studio</option>");
  });

  it("selects the fixed account and says why a removed one keeps the work waiting", () => {
    rows.own = [account("acct_a", "Work"), account("acct_c", "Third")];
    const fixed = renderToStaticMarkup(<ProjectAccounts projectId="proj-p" account="acct_a" />);
    expect(fixed).toMatch(/<option value="acct_a" selected="">Only Claude Work<\/option>/);
    const removed = renderToStaticMarkup(
      <ProjectAccounts projectId="proj-p" account="acct_gone" />,
    );
    expect(removed).toContain(
      "The account chosen for this project was removed, so its work waits. Choose another account.",
    );
  });

  it("shows no row when no account is left to choose and none is fixed", () => {
    rows.own = [account("acct_a", "Work")];
    expect(renderToStaticMarkup(<ProjectAccounts projectId="proj-p" />)).toBe("");
  });

  it("keeps a paused fixed account named and selected, with no removal warning", () => {
    rows.own = [account("acct_a", "Work", { enabled: false }), account("acct_c", "Third")];
    const markup = renderToStaticMarkup(<ProjectAccounts projectId="proj-p" account="acct_a" />);
    expect(markup).toMatch(/<option value="acct_a" selected="">Only Claude Work<\/option>/);
    expect(markup).not.toContain("was removed");
  });

  it("says nothing of removal, and never shows the saved key, before this Mac's accounts arrive", () => {
    rows.own = [];
    rows.ownLoaded = false;
    const markup = renderToStaticMarkup(<ProjectAccounts projectId="proj-p" account="acct_a" />);
    expect(markup).not.toContain("was removed");
    expect(markup).toContain("Only the account chosen for this project");
    expect(markup).not.toContain(">Only acct_a<");
  });
});
