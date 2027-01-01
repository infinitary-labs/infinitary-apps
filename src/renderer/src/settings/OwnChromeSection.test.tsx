import * as m from "@shared/i18n/messages.generated";
import type { OwnChromeView } from "@shared/ownChrome/setting";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  drawnChange,
  OwnChromeComputerView,
  ownChromeLabelOf,
  ownChromeStatusOf,
} from "./OwnChromeSection";

/**
 * Settings' Your own Chrome (docs/task-browser.md, "The person's own
 * Chrome"): one switch per computer, what narrows it only while it is on,
 * and one line that says what it does now.
 */

const OFF: OwnChromeView = { on: false, useOn: null, tabs: "group", asksFirst: [] };
const ON: OwnChromeView = { ...OFF, on: true, link: "connected", version: "143.0.7499.4" };
const NAMES = new Map([
  ["web", "Web shop"],
  ["app", "Phone app"],
]);

const render = (view: OwnChromeView) =>
  renderToStaticMarkup(
    <OwnChromeComputerView
      view={view}
      computer="Kitchen Mac"
      projects={{ names: NAMES, offered: [] } as never}
      press={async () => true}
      errorOf={() => undefined}
      workingOf={() => false}
    />,
  );

describe("the person's own Chrome, in Settings", () => {
  it("shows only the switch while it is off, and what narrows it while it is on", () => {
    const off = render(OFF);
    expect(off).toContain(m.settingsOwnChromeOff().replace(/'/g, "&#x27;"));
    expect(off).not.toContain("data-own-chrome-tabs");
    const on = render({ ...ON, asksFirst: ["harbor-bank.example"] });
    expect(on).toContain('data-own-chrome-site="harbor-bank.example"');
    expect(on).toContain('<option value="group" selected="">');
    expect(on).toContain("data-own-chrome-use-on");
    expect(on).not.toContain("data-own-chrome-add-again");
  });

  it("offers Add to Chrome again only while the extension is still to be added", () => {
    for (const [link, offered] of [
      ["waiting", true],
      ["no-extension", true],
      ["not-trusted", true],
      ["closed", false],
      ["other-version", false],
    ] as const)
      expect(render({ ...ON, link }).includes("data-own-chrome-add-again"), link).toBe(offered);
  });

  // docs/managed-policy.md: the organization's no shows as its own, and nothing under it can be changed.
  it("says the organization turned it off, whatever the switch was", () => {
    const view: OwnChromeView = { ...ON, organization: true };
    expect(ownChromeLabelOf(view)).toBe(m.settingsPolicyHeading());
    const html = render(view);
    expect(html).toContain(m.settingsOwnChromeOrganization());
    expect(html).not.toContain("data-own-chrome-tabs");
  });

  it("says in one line what the choice does now", () => {
    const say = (view: Partial<OwnChromeView>) =>
      ownChromeStatusOf({ ...ON, ...view }, "Kitchen Mac", NAMES);
    expect(say({})).toBe(m.settingsOwnChromeAll({ computer: "Kitchen Mac" }));
    expect(say({ asksFirst: ["a.example"] })).toBe(
      m.settingsOwnChromeAskOne({ site: "a.example" }),
    );
    expect(say({ asksFirst: ["a.example", "b.example"] })).toBe(m.settingsOwnChromeAskSome());
    expect(say({ useOn: ["web"] })).toBe(m.settingsOwnChromeProjects({ projects: "Web shop" }));
    expect(say({ useOn: [] })).toBe(m.settingsOwnChromeProjectsNone());
    expect(say({ link: "closed" })).toBe(m.settingsOwnChromeClosed({ computer: "Kitchen Mac" }));
    expect(say({ on: false, left: true })).toBe(m.settingsOwnChromeLeft());
    expect(say({ on: false, cannot: "not-listed" })).toBe(m.settingsOwnChromeNotListed());
    expect(ownChromeLabelOf(ON)).toBe(m.settingsOwnChromeLabelConnected({ version: "143" }));
  });

  it("draws a press at once, except Add to Chrome, which only the computer can answer", () => {
    expect(drawnChange(OFF, { kind: "on" })).toEqual(OFF);
    expect(drawnChange(ON, { kind: "off" })).toEqual(OFF);
    const listed = drawnChange(ON, { kind: "ask-first", site: "https://b.example/x", ask: true });
    expect(listed.asksFirst).toEqual(["b.example"]);
    expect(
      drawnChange(listed, { kind: "ask-first", site: "b.example", ask: false }).asksFirst,
    ).toEqual([]);
  });
});
