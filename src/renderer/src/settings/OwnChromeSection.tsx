import { usedOn } from "@shared/accountUseOn";
import { formatList, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  OWN_BROWSERS,
  type OwnBrowser,
  otherOwnBrowser,
  ownBrowserField,
  ownBrowserFullName,
  ownBrowserName,
} from "@shared/ownChrome/browsers";
import {
  askFirstSite,
  browserOn,
  type OwnBrowserStanding,
  type OwnChromeChange,
  type OwnChromeComputer,
  type OwnChromeComputers,
  type OwnChromeProfile,
  type OwnChromeTabs,
  type OwnChromeView,
  PROFILE_NAME_MAX,
  standingOf,
} from "@shared/ownChrome/setting";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "../design";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { Switch } from "../design/core/Switch";
import { useFirstMateName, useHereAs } from "../devices/useFirstMatePlace";
import { plusIcon } from "./ForgeSection";
import { ProjectsPicker, ProjectsTag, usePickerProjects } from "./ProjectsPicker";
import { rowAt } from "./settingSave";
import { useSettingSave } from "./useSettingSave";
import "../accounts/connectChips.css";
import "./forges.css";
import "./integrations.css";

/**
 * The captain's own Chrome or Edge as the browser for a computer's tasks
 * (docs/task-browser.md, "The person's own Chrome"; design skill
 * `components/integrations/IntegrationRow`): one box in Settings ›
 * Integrations after Private sites, one group per computer, since each keeps
 * its own choice, and in it a switch for each of the two that is there.
 * Turning one on asks in the consent dialog first; what a switch is narrowed
 * by shows only while it is on.
 */

/** What a computer's controls say, by the place each stands in. */
type Press = (change: OwnChromeChange, control: string) => Promise<boolean>;

const SWITCH: Record<OwnBrowser, string> = { chrome: "switch", edge: "switch-edge" };
const ON = { chrome: "on", edge: "on-edge" } as const;
const OFF = { chrome: "off", edge: "off-edge" } as const;
/** i18n-exempt: an example address, the same in every language. */
const EXAMPLE_SITE = "harbor-bank.example";

/** What is that browser's own in the view, changed. */
const withOwn = (
  view: OwnChromeView,
  browser: OwnBrowser | undefined,
  to: <T extends Pick<OwnChromeView, "on" | "profiles" | "adding">>(own: T) => T,
): OwnChromeView =>
  browser === "edge" ? (view.edge ? { ...view, edge: to(view.edge) } : view) : to(view);

const withProfiles = (
  view: OwnChromeView,
  browser: OwnBrowser | undefined,
  each: (profile: OwnChromeProfile) => OwnChromeProfile | undefined,
): OwnChromeView =>
  withOwn(view, browser, (own) => ({
    ...own,
    profiles: (own.profiles ?? []).flatMap((profile) => each(profile) ?? []),
  }));

/** The view as a press leaves it, where the press alone says so; the rest waits for the computer's answer. */
export function drawnChange(view: OwnChromeView, change: OwnChromeChange): OwnChromeView {
  switch (change.kind) {
    case "on":
    case "on-edge":
      return view;
    case "off": {
      const { link: _link, version: _version, profiles: _in, adding: _adding, ...rest } = view;
      return { ...rest, on: false };
    }
    case "off-edge": {
      if (!view.edge) return view;
      const { cannot, left } = view.edge;
      return {
        ...view,
        edge: { on: false, ...(cannot ? { cannot } : {}), ...(left ? { left } : {}) },
      };
    }
    case "use-on":
      return { ...view, useOn: change.projects };
    case "tabs":
      return { ...view, tabs: change.tabs };
    case "ask-first": {
      const read = askFirstSite(change.site);
      if (!read.ok) return view;
      const others = view.asksFirst.filter((site) => site !== read.site);
      return { ...view, asksFirst: change.ask ? [...others, read.site].sort() : others };
    }
    case "add-profile":
      return withOwn(view, browserOn(view), (own) => ({ ...own, adding: true }));
    case "use-profile":
      return withProfiles(view, change.browser, (one) => ({
        ...one,
        on: one.id === change.id ? change.on : one.on && !change.on,
      }));
    case "name-profile":
      return withProfiles(view, change.browser, (one) => {
        if (one.id !== change.id) return one;
        const { name: _name, ...rest } = one;
        return { ...rest, ...(change.name.trim() ? { name: change.name.trim() } : {}) };
      });
    case "remove-profile":
      return withProfiles(view, change.browser, (one) => (one.id === change.id ? undefined : one));
  }
}

/** The browsers with a row: each that is on that computer, or that says something still; Chrome where neither is. */
export function ownBrowsersOf(view: OwnChromeView): readonly OwnBrowser[] {
  const there = OWN_BROWSERS.filter((browser) => {
    const own = standingOf(view, browser);
    return own && (own.on || own.left || own.cannot !== "not-installed");
  });
  return there.length > 0 ? there : ["chrome"];
}

/** The word beside that browser's switch. */
export function ownChromeLabelOf(view: OwnChromeView, which: OwnBrowser = "chrome"): string {
  if (view.organization) return m.settingsPolicyHeading();
  const own = standingOf(view, which);
  if (!own?.on) return m.settingsOwnChromeLabelOff();
  const browser = ownBrowserName(which);
  switch (own.link) {
    case "connected":
      return m.settingsOwnChromeLabelConnected({
        browser,
        version: own.version?.split(".")[0] ?? "",
      });
    case "waiting":
      return m.settingsOwnChromeLabelWaiting({ browser });
    case "closed":
      return m.settingsOwnChromeLabelClosed({ browser });
    default:
      return m.settingsOwnChromeLabelOn();
  }
}

/** Why that browser cannot be turned on there. */
export function ownChromeCannotOf(view: OwnChromeView, which: OwnBrowser): string | undefined {
  if (view.organization) return m.settingsOwnChromeOrganization();
  const cannot = standingOf(view, which)?.cannot;
  if (cannot === "not-installed")
    return m.settingsOwnChromeNoChrome({ browser: ownBrowserFullName(which) });
  return cannot && m.settingsOwnChromeNotListed();
}

/** One line on what the choice does now, or what keeps it from doing so. */
export function ownChromeStatusOf(
  view: OwnChromeView,
  computer: string,
  names: ReadonlyMap<string, string>,
): string {
  const rows = ownBrowsersOf(view);
  const which = browserOn(view);
  const cannot = (which ? [which] : rows).map((row) => ownChromeCannotOf(view, row));
  if (cannot[0] && cannot.every(Boolean)) return cannot[0];
  const left = (which ? [] : rows).filter((row) => standingOf(view, row)?.left);
  if (left.length > 0)
    return left.map((row) => m.settingsOwnChromeLeft({ browser: ownBrowserName(row) })).join(" ");
  if (!which) return m.settingsOwnChromeOff();
  const browser = ownBrowserName(which);
  switch (standingOf(view, which)?.link) {
    case "waiting":
      return which === "edge" ? m.settingsOwnEdgeWaiting() : m.settingsOwnChromeWaiting();
    case "closed":
      return m.settingsOwnChromeClosed({ browser, computer });
    case "no-extension":
      return m.settingsOwnChromeNoExtension({ browser, computer });
    case "not-trusted":
      return m.settingsOwnChromeNotTrusted({ browser });
    case "other-version":
      return m.settingsOwnChromeOtherVersion({ browser });
    case "other-profile":
      return m.settingsOwnChromeOtherProfile({ browser, computer });
    case "no-profile":
      return m.settingsOwnChromeNoProfile({ browser });
    case "no-key":
      return m.settingsOwnChromeNoKey({ browser });
  }
  if (view.useOn) {
    const ticked = [...names].filter(([id]) => usedOn(view.useOn ?? undefined, id));
    return ticked.length === 0
      ? m.settingsOwnChromeProjectsNone({ browser })
      : m.settingsOwnChromeProjects({ projects: formatList(ticked.map(([, name]) => name)) });
  }
  const [only, ...more] = view.asksFirst;
  if (!only) return m.settingsOwnChromeAll({ browser, computer });
  return more.length > 0
    ? m.settingsOwnChromeAskSome({ browser })
    : m.settingsOwnChromeAskOne({ browser, site: only });
}

/** What the consent says Infinitary cannot hold, which on some computers includes its own key. */
export const ownChromeCannotHoldOf = (view: OwnChromeView, which: OwnBrowser = "chrome") => {
  const browser = ownBrowserName(which);
  const text = m.settingsOwnChromeCannotHoldText({ browser });
  return view.keyOpen ? `${text} ${m.settingsOwnChromeCannotHoldKey({ browser })}` : text;
};

/** What the consent for that browser says of the choice, and of the other one where it is on. */
export const ownChromeChoiceOf = (view: OwnChromeView, which: OwnBrowser) => {
  const other = otherOwnBrowser(which);
  const text = m.settingsOwnChromeChoiceText({ browser: ownBrowserName(which) });
  return standingOf(view, other)?.on
    ? `${m.settingsOwnChromeInstead({ other: ownBrowserName(other) })} ${text}`
    : text;
};

/** Whether the extension is still to be added, so Add to Chrome, or to Edge, is offered again. */
const wantsAdding = ({ link, profiles }: OwnBrowserStanding) =>
  link === "waiting" ||
  link === "no-extension" ||
  link === "not-trusted" ||
  (link === "no-profile" && !profiles);

function Row({
  name,
  hint,
  children,
  error,
}: {
  name: string;
  hint?: string;
  children?: React.ReactNode;
  error?: string | undefined;
}) {
  return (
    <div className="fm-own-chrome-row">
      <div className="fm-own-chrome-words">
        <span className="fm-own-chrome-name">{name}</span>
        {hint && <span className="fm-own-chrome-hint">{hint}</span>}
        {error && (
          <span role="status" className="fm-private-sites-error" data-own-chrome-error="">
            {error}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

/** One profile's name, kept as its field is left or Enter is pressed. */
function ProfileName({
  browser,
  profile,
  shown,
  press,
}: {
  browser: OwnBrowser;
  profile: OwnChromeProfile;
  shown: string;
  press: Press;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const keep = () => {
    if (draft !== null && draft.trim() !== (profile.name ?? ""))
      void press(
        {
          kind: "name-profile",
          id: profile.id,
          name: draft,
          ...ownBrowserField(browser),
        },
        "profiles",
      );
    setDraft(null);
  };
  return (
    <Input
      value={draft ?? profile.name ?? ""}
      placeholder={m.settingsOwnChromeProfileNumber({ number: formatNumber(profile.id) })}
      aria-label={m.settingsOwnChromeProfileName({ profile: shown })}
      maxLength={PROFILE_NAME_MAX}
      autoComplete="off"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={keep}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        keep();
      }}
    />
  );
}

/** That browser's profiles the extension is in: with one that is on there is nothing to choose, so only a way to add another. */
function Profiles({
  browser,
  own,
  press,
  errorOf,
}: {
  browser: OwnBrowser;
  own: OwnBrowserStanding;
  press: Press;
  errorOf: (control: string) => string | undefined;
}) {
  const profiles = own.profiles ?? [];
  const name = { browser: ownBrowserName(browser) };
  if (profiles.length === 0) return null;
  const listed = profiles.length > 1 || profiles.some(({ on }) => !on);
  return (
    <>
      <Row
        name={m.settingsOwnChromeProfiles(name)}
        hint={
          own.adding
            ? m.settingsOwnChromeProfilesAdding(name)
            : listed
              ? m.settingsOwnChromeProfilesHint()
              : m.settingsOwnChromeProfilesOne()
        }
        error={errorOf("profiles")}
      >
        <Button
          variant="secondary"
          size="sm"
          data-own-chrome-add-profile=""
          onClick={() => void press({ kind: "add-profile" }, "profiles")}
        >
          {m.settingsOwnChromeProfileAdd()}
        </Button>
      </Row>
      {listed && (
        <ul className="fm-private-sites-list" aria-label={m.settingsOwnChromeProfiles(name)}>
          {profiles.map((profile) => {
            const shown =
              profile.name ??
              m.settingsOwnChromeProfileNumber({ number: formatNumber(profile.id) });
            return (
              <li
                key={profile.id}
                className="fm-own-chrome-site"
                data-own-chrome-profile={profile.id}
              >
                <span className="fm-own-chrome-profile-name">
                  <ProfileName browser={browser} profile={profile} shown={shown} press={press} />
                </span>
                <Switch
                  checked={profile.on}
                  label={
                    profile.open
                      ? m.settingsOwnChromeProfileOpen()
                      : m.settingsOwnChromeProfileClosed()
                  }
                  labelPosition="before"
                  aria-label={m.settingsOwnChromeProfileUse({ profile: shown })}
                  onChange={(on) =>
                    void press(
                      { kind: "use-profile", id: profile.id, on, ...ownBrowserField(browser) },
                      "profiles",
                    )
                  }
                />
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`${m.settingsWebsiteSignInsRemove()} ${shown}`}
                  onClick={() =>
                    void press(
                      { kind: "remove-profile", id: profile.id, ...ownBrowserField(browser) },
                      "profiles",
                    )
                  }
                >
                  {m.settingsWebsiteSignInsRemove()}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function AsksFirst({
  browser,
  view,
  press,
  errorOf,
}: {
  /** What the person calls the one that is on. */
  browser: string;
  view: OwnChromeView;
  press: Press;
  errorOf: (control: string) => string | undefined;
}) {
  const ids = useId();
  const chip = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const wasAdding = useRef(adding);
  useEffect(() => {
    if (wasAdding.current && !adding) chip.current?.focus();
    wasAdding.current = adding;
  }, [adding]);
  const close = () => {
    setAdding(false);
    setDraft("");
    setRefused(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const read = askFirstSite(draft);
    if (!read.ok) return setRefused(read.text);
    void press({ kind: "ask-first", site: read.site, ask: true }, "sites");
    close();
  };
  return (
    <>
      <Row
        name={m.settingsOwnChromeAskFirst()}
        {...(view.asksFirst.length === 0
          ? { hint: m.settingsOwnChromeAskFirstNone({ browser }) }
          : {})}
        error={errorOf("sites")}
      />
      {view.asksFirst.length > 0 && (
        <ul className="fm-private-sites-list" aria-label={m.settingsOwnChromeAskFirst()}>
          {view.asksFirst.map((site) => (
            <li key={site} className="fm-own-chrome-site" data-own-chrome-site={site}>
              <span className="fm-own-chrome-site-name">
                {site}
                <span className="fm-private-sites-suffix">
                  {" "}
                  {m.settingsOwnChromeAsks({ browser })}
                </span>
              </span>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`${m.settingsWebsiteSignInsRemove()} ${site}`}
                onClick={() => void press({ kind: "ask-first", site, ask: false }, "sites")}
              >
                {m.settingsWebsiteSignInsRemove()}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="fm-own-chrome-foot">
        {adding ? (
          <form
            className="fm-private-sites-form"
            data-own-chrome-site-form=""
            aria-label={m.settingsOwnChromeAddSite()}
            onSubmit={submit}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              close();
            }}
          >
            <div className="fm-forges-field">
              <label htmlFor={`${ids}-site`}>{m.settingsOwnChromeAddSite()}</label>
              <Input
                mono
                id={`${ids}-site`}
                value={draft}
                placeholder={EXAMPLE_SITE}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                autoFocus
                aria-invalid={refused ? true : undefined}
                aria-describedby={refused ? `${ids}-refused` : undefined}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setRefused(null);
                }}
              />
            </div>
            {refused && (
              <p id={`${ids}-refused`} role="status" className="fm-private-sites-error">
                {refused}
              </p>
            )}
            <div className="fm-forges-aside-actions">
              <Button type="submit" variant="primary" size="sm" disabled={draft.trim() === ""}>
                {m.dialogAdd()}
              </Button>
              <Button variant="ghost" size="sm" onClick={close}>
                {m.dialogCancel()}
              </Button>
            </div>
          </form>
        ) : (
          <div className="fm-connect-chips">
            <button
              ref={chip}
              type="button"
              className="fm-connect-chip"
              aria-label={m.settingsOwnChromeAddSite()}
              aria-expanded={false}
              data-own-chrome-add-site=""
              onClick={() => setAdding(true)}
            >
              {plusIcon}
              <span>{m.settingsPrivateSitesOpen()}</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function OwnChromeComputerView({
  view,
  computer,
  projects,
  press,
  errorOf,
  workingOf,
}: {
  view: OwnChromeView;
  /** The computer by name, or "this computer" on its own window. */
  computer: string;
  projects: ReturnType<typeof usePickerProjects>;
  press: Press;
  errorOf: (control: string) => string | undefined;
  workingOf: (control: string) => boolean;
}) {
  const [asking, setAsking] = useState<OwnBrowser | null>(null);
  const [picking, setPicking] = useState(false);
  const status = ownChromeStatusOf(view, computer, projects.names);
  const which = browserOn(view);
  const own = which && !ownChromeCannotOf(view, which) ? standingOf(view, which) : undefined;
  const browser = ownBrowserName(which);
  const turnOn = async (row: OwnBrowser) => {
    if (await press({ kind: ON[row] }, SWITCH[row])) setAsking(null);
  };
  const consentTo = { browser: ownBrowserName(asking ?? undefined) };
  return (
    <>
      {ownBrowsersOf(view).map((row) => {
        const named = { browser: ownBrowserName(row) };
        const on = standingOf(view, row)?.on === true;
        const cannot = ownChromeCannotOf(view, row);
        const off = cannot !== undefined && (view.organization === true || !on);
        return (
          <Row
            key={row}
            name={m.settingsOwnChromeUse(named)}
            hint={m.settingsOwnChromeUseHint({ ...named, computer })}
            error={asking === row ? undefined : errorOf(SWITCH[row])}
          >
            <Switch
              checked={on && !view.organization}
              label={ownChromeLabelOf(view, row)}
              labelPosition="before"
              aria-label={m.settingsOwnChromeUse(named)}
              off={off}
              pending={workingOf(SWITCH[row]) && asking !== row}
              {...(off ? { note: cannot } : {})}
              onChange={(next) =>
                next ? setAsking(row) : void press({ kind: OFF[row] }, SWITCH[row])
              }
            />
          </Row>
        );
      })}
      {which && own && (
        <>
          <Profiles browser={which} own={own} press={press} errorOf={errorOf} />
          <Row
            name={m.settingsOwnChromeUseOn()}
            hint={m.settingsOwnChromeUseOnHint({ browser })}
            error={errorOf("use-on")}
          >
            <ProjectsTag saved={view.useOn ?? undefined} names={projects.names} />
            <Button
              variant="secondary"
              size="sm"
              data-own-chrome-use-on=""
              aria-expanded={picking}
              aria-label={`${m.settingsOwnChromeUseOn()} ${m.settingsOwnChromeChange()}`}
              onClick={() => setPicking(!picking)}
            >
              {view.useOn ? m.settingsOwnChromeChange() : m.projectsPickerAll()}
            </Button>
          </Row>
          {picking && (
            <div className="fm-own-chrome-picker">
              <ProjectsPicker
                name="own-chrome"
                legend={m.settingsOwnChromeUseOnLegend({ browser })}
                projects={projects.offered}
                saved={view.useOn ?? undefined}
                onSave={(chosen) => press({ kind: "use-on", projects: chosen }, "use-on")}
                onClose={() => setPicking(false)}
              />
            </div>
          )}
          <Row name={m.settingsOwnChromeTabs()} error={errorOf("tabs")}>
            <select
              className="fm-own-chrome-select"
              data-own-chrome-tabs=""
              aria-label={m.settingsOwnChromeTabs()}
              value={view.tabs}
              onChange={(event) =>
                void press({ kind: "tabs", tabs: event.target.value as OwnChromeTabs }, "tabs")
              }
            >
              <option value="group">{m.settingsOwnChromeTabsGroup()}</option>
              <option value="window">{m.settingsOwnChromeTabsWindow()}</option>
            </select>
          </Row>
          <AsksFirst browser={browser} view={view} press={press} errorOf={errorOf} />
        </>
      )}
      <div className="fm-own-chrome-status" role="status" data-own-chrome-status="">
        <span>{status}</span>
        {which && own && wantsAdding(own) && (
          <Button
            variant="secondary"
            size="sm"
            pending={workingOf(SWITCH[which])}
            data-own-chrome-add-again=""
            onClick={() => void press({ kind: ON[which] }, SWITCH[which])}
          >
            {m.settingsOwnChromeAdd({ browser })}
          </Button>
        )}
      </div>
      {asking && (
        <ConsentDialog
          title={m.settingsOwnChromeConsent({ ...consentTo, computer })}
          facts={[
            [m.settingsOwnChromeReaches(), m.settingsOwnChromeReachesText(consentTo)],
            [m.settingsOwnChromeChoice(), ownChromeChoiceOf(view, asking)],
            [m.settingsOwnChromeSee(), m.settingsOwnChromeSeeText(consentTo)],
            [m.settingsOwnChromeCannotHold(), ownChromeCannotHoldOf(view, asking)],
          ]}
          act={m.settingsOwnChromeAdd(consentTo)}
          acting={workingOf(SWITCH[asking])}
          onAct={() => void turnOn(asking)}
          onClose={() => setAsking(null)}
        >
          {errorOf(SWITCH[asking]) && (
            <p role="alert" className="fm-private-sites-error">
              {errorOf(SWITCH[asking])}
            </p>
          )}
        </ConsentDialog>
      )}
    </>
  );
}

/** How often the box reads again: while a browser is waited for, and while one is on or held off, to follow it and another computer's policy. */
const WAITING_READ_MS = 2_000;
const ON_READ_MS = 10_000;

/** The place of one control of a computer's box; the home's own row has no device id. */
const placeOf = (deviceId: string | undefined, control: string) =>
  rowAt(deviceId ?? "here", control);

export function OwnChromeSection() {
  const ids = useId();
  const here = useHereAs();
  const firstMateName = useFirstMateName();
  const projects = usePickerProjects();
  const { value, refresh, save, error, errors, working } = useSettingSave<OwnChromeComputers>(() =>
    window.infinitary.browser.ownChrome(),
  );
  // The organization's no shows, and goes, as its policy changes.
  useEffect(() => {
    void refresh();
    return window.infinitary.policy.onChange(() => void refresh());
  }, [refresh]);
  const views =
    value?.computers.flatMap(({ view }): Pick<OwnBrowserStanding, "link" | "adding">[] => {
      const which = view && browserOn(view);
      const own = which && standingOf(view, which);
      return own ? [own] : view?.organization ? [view] : [];
    }) ?? [];
  const every =
    views.length === 0
      ? undefined
      : views.some(({ link, adding }) => link === "waiting" || adding)
        ? WAITING_READ_MS
        : ON_READ_MS;
  useEffect(() => {
    if (every === undefined) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, every);
    return () => clearInterval(timer);
  }, [every, refresh]);
  const press = useCallback(
    (deviceId: string | undefined, change: OwnChromeChange, control: string) => {
      const withView = (view: OwnChromeView) => (list: OwnChromeComputers) => ({
        computers: list.computers.map((one) =>
          one.deviceId === deviceId ? { ...one, view } : one,
        ),
      });
      return save(
        async () => {
          const made = await window.infinitary.browser.changeOwnChrome(
            change,
            ...(deviceId ? [{ deviceId }] : []),
          );
          if (!made.ok) throw new Error(made.text);
          const now = await window.infinitary.browser.ownChrome();
          return withView(made.view)(now);
        },
        // Only the computer can say what adding the extension comes to.
        change.kind === "on" || change.kind === "on-edge"
          ? undefined
          : (list) => ({
              computers: list.computers.map((one) =>
                one.deviceId === deviceId && one.view
                  ? { ...one, view: drawnChange(one.view, change) }
                  : one,
              ),
            }),
        placeOf(deviceId, control),
      );
    },
    [save],
  );
  const computers = value?.computers ?? [];
  if (computers.length === 0 && !error) return null;
  const nameOf = ({ deviceId, name }: OwnChromeComputer) =>
    deviceId ? (name ?? "") : (firstMateName ?? m.placeThisComputer());
  const headingOf = (one: OwnChromeComputer) =>
    one.deviceId || firstMateName
      ? m.settingsWebsiteSignInsOn({ computer: nameOf(one) })
      : m.settingsWebsiteSignInsOnHere();
  return (
    <section
      aria-labelledby={`${ids}-title`}
      className="fm-forges-box fm-private-sites"
      data-setting="own-chrome"
      data-own-chrome=""
    >
      <div className="fm-private-sites-head">
        <div id={`${ids}-title`} className="fm-integrations-inbox-title">
          {m.settingsOwnChromeTitle()}
        </div>
        <p className="fm-integrations-door-lead">{m.settingsOwnChromeLead()}</p>
        {error && (
          <p role="status" className="fm-private-sites-error">
            {here(error)}
          </p>
        )}
      </div>
      {computers.map((one) => (
        <section
          key={one.deviceId ?? "here"}
          aria-label={headingOf(one)}
          className="fm-forges-group"
          data-own-chrome-computer={one.deviceId ?? "here"}
        >
          <div className="fm-own-chrome-computer">{headingOf(one)}</div>
          {one.view ? (
            <OwnChromeComputerView
              view={one.view}
              computer={nameOf(one)}
              projects={projects}
              press={(change, control) => press(one.deviceId, change, control)}
              errorOf={(control) => {
                const said = errors?.[placeOf(one.deviceId, control)];
                return said && (one.deviceId ? said : here(said));
              }}
              workingOf={(control) => working?.includes(placeOf(one.deviceId, control)) === true}
            />
          ) : (
            <p className="fm-own-chrome-status">
              {one.unread === "older"
                ? m.settingsOwnChromeOlder({ computer: nameOf(one) })
                : m.settingsOwnChromeUnreachable({ computer: nameOf(one) })}
            </p>
          )}
        </section>
      ))}
    </section>
  );
}
