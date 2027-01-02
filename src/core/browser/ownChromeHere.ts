import { readFile } from "node:fs/promises";
import { usedOn } from "@shared/accountUseOn";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  OWN_BROWSERS,
  type OwnBrowser,
  otherOwnBrowser,
  ownBrowserFullName,
  ownBrowserName,
} from "@shared/ownChrome/browsers";
import {
  ASKS_FIRST_MAX,
  askFirstSite,
  type OwnBrowserStanding,
  type OwnChromeChange,
  type OwnChromeChanged,
  type OwnChromeView,
  ownChromeSettingSchema,
} from "@shared/ownChrome/setting";
import { z } from "zod";
import { writePrivate } from "../devices/identity";
import { type HostOwnChrome, HostOwnChromeRefused } from "../host";
import type { OwnChromeChoice } from "./ownChrome";
import type { TaskBrowsers } from "./taskBrowsers";

/**
 * What the person chose about their own Chrome or Edge on this computer
 * (docs/task-browser.md, "The person's own Chrome"), and the one owner of it:
 * the home and each computer that runs work keep one of their own, in one
 * file, and nothing of it crosses between them. It makes and ends the way to
 * the extension as the switch and the organization's policy say, and answers
 * the task browsers' questions as each page is decided.
 *
 * At most one of the two browsers is on: the person's last press decides, and
 * turning one on turns the other off as its own switch does. A stop counts in
 * both, and a yes only in the browser it was given for.
 */

/** What each browser has of its own. */
const ownSchema = z.object({
  on: z.boolean(),
  /** The browser's profiles the person added the extension to, each by the key its extension proves itself with. */
  profiles: z.array(
    z.object({
      id: z.number().int().positive(),
      key: z.string(),
      name: z.string().optional(),
    }),
  ),
  /** The one of them tasks use. */
  used: z.number().int().positive().optional(),
  /** The person pressed Add to Chrome, or to Edge, and no extension joined since: the next to prove itself does. */
  adding: z.literal(true).optional(),
  /** The tasks the person stopped there, until their yes on the task's card or its close. */
  stopped: z.array(z.string()),
  /** The ask-first sites each task has the person's yes for. */
  allowed: z.record(z.string(), z.array(z.string())),
  /** The switch went off with the browser closed, so the extension is still in it. */
  left: z.literal(true).optional(),
});
type OwnRecord = z.infer<typeof ownSchema>;

/** Chrome's own part is the record's top, as it was before Edge, so an app from then reads Chrome as off while Edge is on. */
const recordSchema = ownChromeSettingSchema.extend(ownSchema.shape).extend({
  version: z.literal(1),
  edge: ownSchema.optional(),
  /** A computer that runs work keeps what its home's organization last said. */
  homeOff: z.literal(true).optional(),
});
type OwnChromeRecord = z.infer<typeof recordSchema>;

const FRESH_OWN: OwnRecord = { on: false, profiles: [], stopped: [], allowed: {} };
const FRESH: OwnChromeRecord = {
  version: 1,
  useOn: null,
  tabs: "group",
  asksFirst: [],
  ...FRESH_OWN,
};

/** A task's tab group, by its key and its short name. */
export function ownChromeTitle(
  task: { key?: string | null; shortTitle?: string | null; title?: string } | undefined,
): string {
  // i18n-exempt: the product's own name, for a task with neither.
  return [task?.key, task?.shortTitle || task?.title].filter(Boolean).join(" · ") || "Infinitary";
}

export type OwnChromeHereOptions = {
  file: string;
  own: HostOwnChrome;
  /** This computer's own managed policy turns it off (docs/managed-policy.md). */
  off: () => boolean;
  /** The task's project, for Use on: null for one tied to none. */
  project: (taskId: string) => string | null;
  /** What the task's tab group is called. */
  title: (taskId: string) => string;
  browsers: () => TaskBrowsers;
  log?: (line: string) => void;
  /** Stands in for `KEY_LOOK_MS` in a test. */
  keyLookMs?: number;
};

/** How often a secret store that held back the app's key is asked again, which asks the person nothing. */
const KEY_LOOK_MS = 30_000;

/** One browser turned off: nothing it was joined by counts after. */
const AS_OFF = {
  on: false,
  profiles: [],
  used: undefined,
  adding: undefined,
} satisfies Partial<OwnRecord>;

const failed = (browser: OwnBrowser) =>
  m.settingsOwnChromeFailed({ browser: ownBrowserName(browser) });

const keyless = (error: unknown) => error instanceof HostOwnChromeRefused && error.gap === "no-key";

export class OwnChromeHere {
  private held: OwnChromeRecord | undefined;
  /** The way being made or ended, one at a time, so the last thing asked is how it stays. */
  private way: Promise<unknown> = Promise.resolve();
  private keyLook: NodeJS.Timeout | undefined;

  /** The record as it was left; until it is read, no task uses the person's Chrome. */
  private readonly read: Promise<void>;

  constructor(private readonly options: OwnChromeHereOptions) {
    this.read = this.load();
  }

  /** An unreadable record is as none was: off. */
  private async load(): Promise<void> {
    const kept = await readFile(this.options.file, "utf8")
      .then((text) => recordSchema.safeParse(JSON.parse(text)))
      .catch(() => undefined);
    this.held = kept?.success ? kept.data : FRESH;
  }

  private get record(): OwnChromeRecord {
    return this.held ?? FRESH;
  }

  /** Kept on disk before it counts, so no restart brings back what the person took away. */
  private save(next: Partial<OwnChromeRecord>): void {
    const record = { ...this.record, ...next };
    writePrivate(this.options.file, `${JSON.stringify(record)}\n`);
    this.held = record;
  }

  private of(browser: OwnBrowser): OwnRecord {
    return browser === "edge" ? (this.record.edge ?? FRESH_OWN) : this.record;
  }

  /** The one tasks use, or the last that Chrome's part says nothing of: Chrome. */
  private get browser(): OwnBrowser {
    return !this.record.on && this.record.edge?.on ? "edge" : "chrome";
  }

  private get own(): OwnRecord {
    return this.of(this.browser);
  }

  /** What changes of each browser's own, in one write. */
  private saveOwn(next: Partial<Record<OwnBrowser, Partial<OwnRecord>>>): void {
    this.save({
      ...next.chrome,
      ...(next.edge ? { edge: { ...this.of("edge"), ...next.edge } } : {}),
    });
  }

  private saveFor(browser: OwnBrowser, next: Partial<OwnRecord>): void {
    this.saveOwn({ [browser]: next });
  }

  private off(): boolean {
    return this.options.off() || this.record.homeOff === true;
  }

  /** What the task browsers ask as they decide each page and request (`./ownChrome.ts`). */
  readonly choice: OwnChromeChoice = {
    uses: (taskId) =>
      this.own.on &&
      this.own.used !== undefined &&
      !this.off() &&
      usedOn(this.record.useOn ?? undefined, this.options.project(taskId)),
    browser: () => this.browser,
    profile: () => this.own.used,
    asksFirst: () => this.record.asksFirst,
    allowed: (taskId, site) => this.own.allowed[taskId]?.includes(site) === true,
    title: (taskId) => this.options.title(taskId),
    ownWindow: () => this.record.tabs === "window",
    stopped: (taskId) => this.own.stopped.includes(taskId),
    // A stop is of the person's own browser, whichever it was: each waits for a yes of its own.
    stop: (taskId) => {
      const waits = OWN_BROWSERS.filter((each) => !this.of(each).stopped.includes(taskId));
      if (waits.length > 0)
        this.saveOwn(
          Object.fromEntries(
            waits.map((each) => [each, { stopped: [...this.of(each).stopped, taskId] }]),
          ),
        );
    },
    allow: (taskId, sites) => {
      const { stopped, allowed } = this.own;
      const had = allowed[taskId] ?? [];
      this.saveFor(this.browser, {
        stopped: stopped.filter((each) => each !== taskId),
        ...(sites.length > 0
          ? { allowed: { ...allowed, [taskId]: [...new Set([...had, ...sites])] } }
          : {}),
      });
    },
    refuse: (browser, taskId, sites, stopped) => {
      const was = this.of(browser);
      const { [taskId]: had = [], ...others } = was.allowed;
      const left = had.filter((site) => !sites.includes(site));
      this.saveFor(browser, {
        allowed: left.length > 0 ? { ...others, [taskId]: left } : others,
        ...(stopped ? { stopped: [...new Set([...was.stopped, taskId])] } : {}),
      });
    },
    forget: (taskId) => {
      const knows = OWN_BROWSERS.filter(
        (each) => this.of(each).allowed[taskId] || this.of(each).stopped.includes(taskId),
      );
      if (knows.length === 0) return;
      this.saveOwn(
        Object.fromEntries(
          knows.map((each) => {
            const { [taskId]: _had, ...allowed } = this.of(each).allowed;
            const stopped = this.of(each).stopped.filter((one) => one !== taskId);
            return [each, { allowed, stopped }];
          }),
        ),
      );
    },
  };

  async view(): Promise<OwnChromeView> {
    await this.read;
    const { useOn, tabs, asksFirst } = this.record;
    const organization = this.off();
    const [chrome, edge] = await Promise.all([this.standing("chrome"), this.standing("edge")]);
    const cannot = <T>(
      standing: OwnBrowserStanding,
      missing: T,
    ): { cannot?: T | "not-listed" | undefined } =>
      standing.cannot === undefined
        ? {}
        : { cannot: standing.cannot === "not-listed" ? standing.cannot : missing };
    return {
      useOn,
      tabs,
      asksFirst,
      ...chrome,
      ...cannot(chrome, "no-chrome" as const),
      edge: { ...edge, ...cannot(edge, "no-edge" as const) },
      ...(organization ? { organization: true as const } : {}),
      ...(this.options.own.way?.keyOpen ? { keyOpen: true as const } : {}),
    } as OwnChromeView;
  }

  /** How one of the two stands. */
  private async standing(browser: OwnBrowser): Promise<OwnBrowserStanding> {
    const { on, profiles, used, adding, left } = this.of(browser);
    const { own } = this.options;
    const cannot = own.way?.cannot(browser);
    const link = on && !this.off() && !cannot ? await this.link(browser) : undefined;
    const version = link === "connected" ? own.version?.() : undefined;
    return {
      on,
      ...(link ? { link } : {}),
      ...(on && profiles.length > 0
        ? {
            profiles: profiles.map(({ id, key, name }) => ({
              id,
              ...(name ? { name } : {}),
              on: id === used,
              open: this.joined().includes(key),
            })),
          }
        : {}),
      ...(on && adding ? { adding } : {}),
      ...(version ? { version } : {}),
      ...(cannot ? { cannot } : {}),
      ...(left && !on ? { left } : {}),
    };
  }

  private joined(): readonly string[] {
    return this.options.own.joined?.() ?? [];
  }

  private async link(browser: OwnBrowser): Promise<OwnBrowserStanding["link"]> {
    const { own } = this.options;
    const { used, adding } = this.of(browser);
    if (used === undefined && !adding) return "no-profile";
    const gap = own.ready() ? undefined : await own.gap(browser);
    // The last two are of one tab's opening, which Settings does not show.
    if (gap === undefined || gap === "no-window" || gap === "no-tab") return "connected";
    if (used === undefined) return gap === "closed" || gap === "no-extension" ? "waiting" : gap;
    return gap !== "closed" && this.joined().length > 0 ? "other-profile" : gap;
  }

  /** The person's press in Settings, or why nothing changed. */
  async change(asked: OwnChromeChange): Promise<OwnChromeChanged> {
    await this.read;
    const refused = await this.apply(asked);
    if (refused !== undefined) return { ok: false, text: refused };
    this.options.browsers().ownChromeHeard();
    return { ok: true, view: await this.view() };
  }

  private async apply(asked: OwnChromeChange): Promise<string | undefined> {
    const { browsers, own } = this.options;
    switch (asked.kind) {
      case "on":
        return this.turnOn("chrome");
      case "on-edge":
        return this.turnOn("edge");
      case "off":
        return this.turnOff("chrome");
      case "off-edge":
        return this.turnOff("edge");
      case "add-profile": {
        if (!this.own.on || this.off()) return failed(this.browser);
        const { browser } = this;
        this.saveFor(browser, { adding: true });
        return own.way?.showStore(browser).then(
          () => undefined,
          () => failed(browser),
        );
      }
      case "use-profile": {
        const browser = asked.browser ?? "chrome";
        const { profiles, used } = this.of(browser);
        if (!profiles.some(({ id }) => id === asked.id) || (used === asked.id) === asked.on)
          return undefined;
        this.saveFor(browser, { used: asked.on ? asked.id : undefined });
        // The one tasks were in is off: a switch, so each of them stops as with the whole setting.
        browsers().ownChromeOff();
        return undefined;
      }
      case "name-profile": {
        const browser = asked.browser ?? "chrome";
        const name = asked.name.trim();
        this.saveFor(browser, {
          profiles: this.of(browser).profiles.map(({ name: had, ...each }) => {
            const now = each.id === asked.id ? name : had;
            return { ...each, ...(now ? { name: now } : {}) };
          }),
        });
        return undefined;
      }
      case "remove-profile": {
        const browser = asked.browser ?? "chrome";
        const { profiles, used } = this.of(browser);
        const gone = profiles.find(({ id }) => id === asked.id);
        if (!gone) return undefined;
        this.saveFor(browser, {
          profiles: profiles.filter((each) => each !== gone),
          ...(used === gone.id ? { used: undefined } : {}),
        });
        if (used === gone.id) browsers().ownChromeOff();
        await own.way?.remove(gone.key);
        return undefined;
      }
      case "use-on":
        this.save({ useOn: asked.projects && [...new Set(asked.projects)] });
        break;
      case "tabs":
        this.save({ tabs: asked.tabs });
        return undefined;
      case "ask-first": {
        const read = askFirstSite(asked.site);
        if (!read.ok) return read.text;
        const others = this.record.asksFirst.filter((site) => site !== read.site);
        if (asked.ask && others.length >= ASKS_FIRST_MAX)
          return m.settingsOwnChromeSitesFull({ number: formatNumber(ASKS_FIRST_MAX) });
        // A task's own yes stands until it closes: the list is about what comes after.
        this.save({ asksFirst: asked.ask ? [...others, read.site].sort() : others });
        break;
      }
    }
    if (own.ready()) await browsers().ownChromeChanged();
    return undefined;
  }

  private async turnOff(browser: OwnBrowser): Promise<undefined> {
    // Off on disk first: nothing that follows can leave a task there.
    const { on, profiles } = this.of(browser);
    if (!on && this.of(otherOwnBrowser(browser)).on) return;
    const open = this.joined();
    this.saveFor(browser, AS_OFF);
    this.options.browsers().ownChromeOff();
    const removed = await this.end(browser, true);
    if (profiles.some(({ key }) => !removed || !open.includes(key)))
      this.saveFor(browser, { left: true });
  }

  private async turnOn(browser: OwnBrowser): Promise<string | undefined> {
    const { own } = this.options;
    if (this.off()) return m.settingsOwnChromeOrganization();
    const cannot = own.way?.cannot(browser);
    if (cannot === "not-installed")
      return m.settingsOwnChromeNoChrome({ browser: ownBrowserFullName(browser) });
    if (cannot === "not-listed") return m.settingsOwnChromeNotListed();
    // A task uses one browser, and this press says which: the other goes as its own switch turns it off.
    const other = otherOwnBrowser(browser);
    while (this.of(other).on) await this.turnOff(other);
    const { on, profiles, used } = this.of(browser);
    const joined = on && own.ready();
    // One added now is a new one, which proves itself with a key of its own, in place of one that does not answer.
    this.saveFor(browser, {
      on: true,
      left: undefined,
      ...(joined
        ? {}
        : { profiles: profiles.filter(({ id }) => id !== used), used: undefined, adding: true }),
    });
    try {
      await this.start();
      if (this.of(browser).on && !own.ready()) await own.way?.showStore(browser);
    } catch (error) {
      // i18n-exempt: a log line
      this.options.log?.(`the way to the person's ${browser} did not open: ${String(error)}`);
      this.saveFor(browser, AS_OFF);
      await this.end(browser, false);
      return keyless(error)
        ? m.settingsOwnChromeNoKey({ browser: ownBrowserName(browser) })
        : failed(browser);
    }
    return undefined;
  }

  /**
   * Whether the extension that proved itself is the person's: the first since
   * they pressed Add to Chrome, or to Edge, or one that joined so before.
   * Tasks use it where they use no other: one that joins beside it waits for
   * its switch. Asked only of an extension in `browser`.
   */
  private trusts(browser: OwnBrowser, key: string): boolean {
    const { on, adding, profiles, used } = this.of(browser);
    if (!on || this.browser !== browser || this.off()) return false;
    if (profiles.some((each) => each.key === key)) return true;
    if (!adding) return false;
    const id = Math.max(0, ...profiles.map((each) => each.id)) + 1;
    this.saveFor(browser, {
      profiles: [...profiles, { id, key }],
      used: used ?? id,
      adding: undefined,
    });
    return true;
  }

  private uses(browser: OwnBrowser, key: string): boolean {
    const { on, profiles, used } = this.of(browser);
    return (
      on && used !== undefined && profiles.some((each) => each.id === used && each.key === key)
    );
  }

  private start(): Promise<void> {
    return this.next(async () => {
      const { browser } = this;
      if (!this.own.on || this.off()) return;
      await this.options.own.way?.start({
        browser,
        fresh: this.own.profiles.length === 0,
        trusts: (key) => this.trusts(browser, key),
        uses: (key) => this.uses(browser, key),
        onChange: () => this.options.browsers().ownChromeHeard(),
        onRemoved: (tasks) => this.options.browsers().ownChromeRemoved(tasks),
      });
    });
  }

  /** Whether the extension was there to take itself out. */
  private end(browser: OwnBrowser, remove: boolean): Promise<boolean> {
    return this.next(async () => (await this.options.own.way?.stop({ browser, remove })) === true);
  }

  private next<T>(run: () => Promise<T>): Promise<T> {
    const after = this.way.then(run);
    this.way = after.catch(() => undefined);
    return after;
  }

  /** As the app starts: the way is made again where the person had it on. */
  async open(): Promise<void> {
    await this.read;
    const { browser } = this;
    if (!this.own.on || this.options.own.way?.cannot(browser)) return;
    await this.start().catch((error: unknown) => {
      // i18n-exempt: a log line
      this.options.log?.(`the way to the person's ${browser} did not open: ${String(error)}`);
      if (!keyless(error)) return;
      clearTimeout(this.keyLook);
      this.keyLook = setTimeout(() => void this.open(), this.options.keyLookMs ?? KEY_LOOK_MS);
      this.keyLook.unref();
    });
  }

  /** What the home's organization says, kept here while the home is out of reach. */
  async homeSaid(off: boolean): Promise<void> {
    await this.read;
    if (off === (this.record.homeOff === true)) return;
    this.save({ homeOff: off ? true : undefined });
    await this.policyChanged();
  }

  /**
   * The organization's policy changed: off beats everything, so each task
   * leaves the person's Chrome at once. The extension stays, which only the
   * person's own switch takes out.
   */
  async policyChanged(): Promise<void> {
    await this.read;
    if (!this.own.on) return;
    if (this.off()) {
      await this.options.browsers().ownChromeChanged();
      await this.end(this.browser, false);
    } else await this.open();
    this.options.browsers().ownChromeHeard();
  }

  /** The app quits: the extension closes every tab a task has there. */
  close(): void {
    clearTimeout(this.keyLook);
    void this.end(this.browser, false).catch(() => undefined);
  }
}
