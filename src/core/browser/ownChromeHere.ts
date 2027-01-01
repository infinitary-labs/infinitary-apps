import { readFile } from "node:fs/promises";
import { usedOn } from "@shared/accountUseOn";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  ASKS_FIRST_MAX,
  askFirstSite,
  type OwnChromeChange,
  type OwnChromeChanged,
  type OwnChromeView,
  ownChromeSettingSchema,
} from "@shared/ownChrome/setting";
import { z } from "zod";
import { writePrivate } from "../devices/identity";
import type { HostOwnChrome } from "../host";
import type { OwnChromeChoice } from "./ownChrome";
import type { TaskBrowsers } from "./taskBrowsers";

/**
 * What the person chose about their own Chrome on this computer
 * (docs/task-browser.md, "The person's own Chrome"), and the one owner of it:
 * the home and each computer that runs work keep one of their own, in one
 * file, and nothing of it crosses between them. It makes and ends the way to
 * the extension as the switch and the organization's policy say, and answers
 * the task browsers' questions as each page is decided.
 */

const recordSchema = ownChromeSettingSchema.extend({
  version: z.literal(1),
  /** The extension the person joined, by the key it proves itself with; none while one is waited for. */
  joined: z.string().optional(),
  /** The tasks the person stopped there, until their yes on the task's card or its close. */
  stopped: z.array(z.string()),
  /** The ask-first sites each task has the person's yes for. */
  allowed: z.record(z.string(), z.array(z.string())),
  /** A computer that runs work keeps what its home's organization last said. */
  homeOff: z.literal(true).optional(),
  /** The switch went off with Chrome closed, so the extension is still in it. */
  left: z.literal(true).optional(),
});
type OwnChromeRecord = z.infer<typeof recordSchema>;

const FRESH: OwnChromeRecord = {
  version: 1,
  on: false,
  useOn: null,
  tabs: "group",
  asksFirst: [],
  stopped: [],
  allowed: {},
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
};

export class OwnChromeHere {
  private held: OwnChromeRecord | undefined;
  /** The way being made or ended, one at a time, so the last thing asked is how it stays. */
  private way: Promise<unknown> = Promise.resolve();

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

  private off(): boolean {
    return this.options.off() || this.record.homeOff === true;
  }

  /** What the task browsers ask as they decide each page and request (`./ownChrome.ts`). */
  readonly choice: OwnChromeChoice = {
    uses: (taskId) =>
      this.record.on &&
      this.record.joined !== undefined &&
      !this.off() &&
      usedOn(this.record.useOn ?? undefined, this.options.project(taskId)),
    asksFirst: () => this.record.asksFirst,
    allowed: (taskId, site) => this.record.allowed[taskId]?.includes(site) === true,
    title: (taskId) => this.options.title(taskId),
    ownWindow: () => this.record.tabs === "window",
    stopped: (taskId) => this.record.stopped.includes(taskId),
    stop: (taskId) => {
      if (!this.record.stopped.includes(taskId))
        this.save({ stopped: [...this.record.stopped, taskId] });
    },
    allow: (taskId, sites) => {
      const had = this.record.allowed[taskId] ?? [];
      this.save({
        stopped: this.record.stopped.filter((each) => each !== taskId),
        ...(sites.length > 0
          ? { allowed: { ...this.record.allowed, [taskId]: [...new Set([...had, ...sites])] } }
          : {}),
      });
    },
    refuse: (taskId, sites, stopped) => {
      const { [taskId]: had = [], ...others } = this.record.allowed;
      const left = had.filter((site) => !sites.includes(site));
      this.save({
        allowed: left.length > 0 ? { ...others, [taskId]: left } : others,
        ...(stopped ? { stopped: [...new Set([...this.record.stopped, taskId])] } : {}),
      });
    },
    forget: (taskId) => {
      const { [taskId]: had, ...allowed } = this.record.allowed;
      if (had || this.record.stopped.includes(taskId))
        this.save({ allowed, stopped: this.record.stopped.filter((each) => each !== taskId) });
    },
  };

  async view(): Promise<OwnChromeView> {
    await this.read;
    const { on, useOn, tabs, asksFirst, joined, left } = this.record;
    const { own } = this.options;
    const organization = this.off();
    const cannot = own.way?.cannot();
    const link = on && !organization && !cannot ? await this.link(joined !== undefined) : undefined;
    const version = link === "connected" ? own.version?.() : undefined;
    return {
      on,
      useOn,
      tabs,
      asksFirst,
      ...(link ? { link } : {}),
      ...(version ? { version } : {}),
      ...(organization ? { organization: true as const } : {}),
      ...(cannot ? { cannot } : {}),
      ...(left && !on ? { left } : {}),
    };
  }

  private async link(joined: boolean): Promise<OwnChromeView["link"]> {
    const { own } = this.options;
    const gap = own.ready() ? undefined : await own.gap();
    // The last two are of one tab's opening, which Settings does not show.
    if (gap === undefined || gap === "no-window" || gap === "no-tab") return "connected";
    return !joined && (gap === "closed" || gap === "no-extension") ? "waiting" : gap;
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
        return this.turnOn();
      case "off": {
        // Off on disk first: nothing that follows can leave a task there.
        const joined = this.record.joined !== undefined;
        this.save({ on: false, joined: undefined });
        browsers().ownChromeOff();
        if (!(await this.end(true)) && joined) this.save({ left: true });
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
        // A yes was to the list as it stood: a site put on it again asks again.
        const allowed = Object.fromEntries(
          Object.entries(this.record.allowed).flatMap(([task, sites]) => {
            const left = sites.filter((site) => site !== read.site);
            return left.length > 0 ? [[task, left]] : [];
          }),
        );
        this.save({
          asksFirst: asked.ask ? [...others, read.site].sort() : others,
          ...(asked.ask && others.length === this.record.asksFirst.length ? { allowed } : {}),
        });
        break;
      }
    }
    if (own.ready()) await browsers().ownChromeChanged();
    return undefined;
  }

  private async turnOn(): Promise<string | undefined> {
    const { own } = this.options;
    if (this.off()) return m.settingsOwnChromeOrganization();
    const cannot = own.way?.cannot();
    if (cannot === "no-chrome") return m.settingsOwnChromeNoChrome();
    if (cannot === "not-listed") return m.settingsOwnChromeNotListed();
    // One added now is a new one, which proves itself with a key of its own.
    this.save({ on: true, left: undefined, ...(own.ready() ? {} : { joined: undefined }) });
    try {
      await this.start();
      if (!own.ready()) await own.way?.showStore();
    } catch (error) {
      // i18n-exempt: a log line
      this.options.log?.(`the way to the person's Chrome did not open: ${String(error)}`);
      this.save({ on: false, joined: undefined });
      await this.end(false);
      return m.settingsOwnChromeFailed();
    }
    return undefined;
  }

  /** Whether the extension that proved itself is the person's: the first since they pressed Add to Chrome, then no other. */
  private trusts(key: string): boolean {
    if (!this.record.on || this.off()) return false;
    if (this.record.joined === undefined) this.save({ joined: key });
    return this.record.joined === key;
  }

  private start(): Promise<void> {
    return this.next(async () => {
      if (!this.record.on || this.off()) return;
      await this.options.own.way?.start({
        trusts: (key) => this.trusts(key),
        onChange: () => this.options.browsers().ownChromeHeard(),
        onRemoved: (tasks) => this.options.browsers().ownChromeRemoved(tasks),
      });
    });
  }

  /** Whether the extension was there to take itself out. */
  private end(remove: boolean): Promise<boolean> {
    return this.next(async () => (await this.options.own.way?.stop({ remove })) === true);
  }

  private next<T>(run: () => Promise<T>): Promise<T> {
    const after = this.way.then(run);
    this.way = after.catch(() => undefined);
    return after;
  }

  /** As the app starts: the way is made again where the person had it on. */
  async open(): Promise<void> {
    await this.read;
    if (!this.record.on || this.options.own.way?.cannot()) return;
    await this.start().catch((error: unknown) =>
      // i18n-exempt: a log line
      this.options.log?.(`the way to the person's Chrome did not open: ${String(error)}`),
    );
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
    if (!this.record.on) return;
    if (this.off()) {
      await this.options.browsers().ownChromeChanged();
      await this.end(false);
    } else await this.open();
    this.options.browsers().ownChromeHeard();
  }

  /** The app quits: the extension closes every tab a task has there. */
  close(): void {
    void this.end(false).catch(() => undefined);
  }
}
