import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AddProjectAccountAsk } from "./AddProjectAccountAsk";

/**
 * Add project's question for a folder inside a project that fixed an account
 * (docs/subscriptions-tab.md, "A project's Account"): a native select, so the
 * keyboard reaches and sets it, with Add and Close beside it.
 */
const studio = { key: "acct_b", name: "Claude Studio" };
const work = { key: "acct_a", name: "Claude Work" };
const draw = (proposed: { key: string; name: string; serves: boolean }) =>
  renderToStaticMarkup(
    <AddProjectAccountAsk
      offer={{ proposed, accounts: proposed.serves ? [work, studio] : [studio] }}
      busy={false}
      onAnswer={() => undefined}
      onClose={() => undefined}
    />,
  );

describe("Add project's account question", () => {
  it("selects the holder's account when the new project can take it, beside the others and any account", () => {
    const markup = draw({ ...studio, serves: true });
    expect(markup).toContain("This folder is inside a project that uses only Claude Studio.");
    expect(markup).toMatch(/<option value="acct_b" selected="">Only Claude Studio<\/option>/);
    expect(markup).toContain(">Only Claude Work</option>");
    expect(markup).toContain(">Any account its Use on allows</option>");
    expect(markup).toContain(">Add</button>");
    expect(markup).toContain(">Close</button>");
  });

  it("says the holder's account cannot serve and selects any account, never offering it", () => {
    const markup = draw({ ...work, serves: false });
    expect(markup).toContain("leaves out a new project");
    expect(markup).toMatch(/<option value="" selected="">Any account its Use on allows<\/option>/);
    expect(markup).not.toContain("Only Claude Work");
  });
});
