import * as m from "@shared/i18n/messages.generated";
import { sendWatched } from "../../app/sentChanges";
import { settingsPage } from "../../settings/phonePages";
import {
  type PhonePageEffect,
  type PhonePageEvent,
  type PhonePageState,
  type PhonePageView,
  type PhoneReading,
  SEALED,
} from "../../settings/phoneSettingsPage";

type Api = typeof window.infinitary;

/**
 * Each request a Settings page names, as this browser makes it. This
 * file's test holds the list whole, so a page cannot name one that is missing here.
 */
// biome-ignore lint/suspicious/noExplicitAny: the page built each request's arguments for its channel, and the computer checks them
export const rowPageCalls = (api: Api): Record<string, (...args: any[]) => Promise<unknown>> => ({
  "inf:models:slots": api.models.slots,
  "inf:models:slots:set": api.models.setSlotMembership,
  "inf:models:slots:reset": () => api.models.resetSlots(),
  "inf:models:speed:set": api.models.setSpeed,
  "inf:models:reasoning:set": api.models.setReasoning,
  "inf:models:reasoning:persistent:set": api.models.setPersistentReasoning,
  "inf:models:available": api.models.available,
  "inf:models:check": api.models.check,
  "inf:settings:routing:get": api.settings.getRouting,
  "inf:settings:routing:set": api.settings.setRouting,
  "inf:settings:firstmate-model:get": api.settings.getFirstmateModel,
  "inf:settings:firstmate-model:set": api.settings.setFirstmateModel,
  "inf:settings:firstmate-account:get": api.settings.getFirstmateAccount,
  "inf:settings:firstmate-account:set": api.settings.setFirstmateAccount,
  "inf:settings:crew-actions:get": api.settings.getCrewActions,
  "inf:settings:crew-actions:set": api.settings.setCrewActions,
  "inf:settings:cost-limit:get": api.settings.getCostLimit,
  "inf:settings:cost-limit:set": api.settings.setCostLimit,
  "inf:policy:get": api.policy.get,
  "inf:accounts:list": api.accounts.list,
  "inf:auth:providers": api.auth.providers,
  "inf:quota:snapshot": api.quota.snapshot,
  "inf:devices:shown": api.devices.shown,
  "inf:devices:sign-ins": api.devices.signIns,
});

/** How the computer stands to this browser, read at each event. */
export type RowPageHome = { name: string; reached: boolean; canChange: boolean; why?: string };

/** What happened, without the name this makes for it. */
type Happened<E = PhonePageEvent> = E extends unknown ? Omit<E, "fresh"> : never;

/** A row whose words this holds until the yes to its change. */
type Held = { row: string; text: string };

/**
 * The Settings pages that change things, in a browser (docs/ios.md, "Settings
 * pages that change"): the same script the phones' apps run, with this
 * window's own requests. What is typed in a sealed row stays here until its
 * one request and never enters the script.
 */
export class RowPages {
  private state: PhonePageState | null = null;
  private page: PhonePageView | null = null;
  private answers: Record<string, unknown> = {};
  private refused: Record<string, string> = {};
  /** The newest reading of each name; an older one that answers later is dropped. */
  private readonly asked = new Map<string, number>();
  private held: Held | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly calls: ReturnType<typeof rowPageCalls>,
    private readonly home: () => RowPageHome,
    private readonly script: typeof settingsPage = settingsPage,
  ) {}

  readonly shown = (): PhonePageView | null => this.page;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  open(page: string): void {
    this.happen({ type: "open", page });
  }
  press(row: string, value = ""): void {
    this.happen({ type: "press", row, value });
  }
  /** A sealed field's button: the script hears which row, and the words wait here. */
  seal(row: string, text: string): void {
    this.happen({ type: "press", row }, { row, text });
  }
  back(): void {
    this.happen({ type: "back" });
  }
  close(): void {
    if (this.page) this.happen({ type: "close" });
  }
  /** The link or a setting on the computer changed: the page reads again once it can. */
  returned(): void {
    if (this.page) this.happen({ type: this.home().reached ? "reached" : "look" });
  }

  private happen(what: Happened, sealing?: Held): void {
    const fresh = crypto.randomUUID();
    const { name, ...home } = this.home();
    const { state, view, effects } = this.script({
      state: this.state,
      event: { ...what, fresh } as PhonePageEvent,
      facts: {
        ...home,
        home: name,
        // A browser cannot ask who holds it, and the computer serves it its own version.
        asksOwner: false,
        changes: null,
        answers: this.answers,
        refused: this.refused,
        now: Date.now(),
      },
    });
    this.state = state;
    this.page = view;
    // Words are kept only for the change this very press started, so a yes never sends others in their place.
    const started =
      state.pending?.id === fresh ||
      state.asking?.row === sealing?.row ||
      effects.some((effect) => effect.do === "send" && effect.id === fresh);
    if (sealing && started) this.held = sealing;
    const held = this.held;
    if (held?.row !== (state.pending?.row ?? state.asking?.row)) this.held = null;
    for (const effect of effects) this.run(effect, held);
    for (const listener of this.listeners) listener();
  }

  private run(effect: PhonePageEffect, held: Held | null): void {
    if (effect.do === "send") void this.send(effect, held);
    if (effect.do === "read") for (const reading of effect.reads) void this.read(reading);
  }

  private async send(
    effect: Extract<PhonePageEffect, { do: "send" }>,
    held: Held | null,
  ): Promise<void> {
    const text = held && held.row === effect.sealed ? held.text : undefined;
    const args = effect.args.map((arg) => filled(arg, effect.sealed, text));
    const { answered, request } = sendWatched(() => this.ask(effect.channel, args));
    try {
      const value = await answered;
      if (effect.takes) this.take(effect.takes, value);
      this.happen({ type: "sent", id: effect.id, ok: true, value });
    } catch (error) {
      this.happen({
        type: "sent",
        id: effect.id,
        ok: false,
        // A change whose answer was lost may have been made: the page reads what the computer holds.
        ...(request.outcome === "lost" ? { away: true } : { error: wordsOf(error) }),
      });
    }
  }

  private async read({ as, channel, args = [] }: PhoneReading): Promise<void> {
    const turn = (this.asked.get(as) ?? 0) + 1;
    this.asked.set(as, turn);
    try {
      const value = await this.ask(channel, args);
      if (this.asked.get(as) !== turn) return;
      this.take(as, value);
    } catch (error) {
      // Out of reach the last answer stays, and the page reads again once the link is back.
      if (this.asked.get(as) !== turn || !this.home().reached) return;
      this.refused = { ...this.refused, [as]: wordsOf(error) };
    }
    this.happen({ type: "look" });
  }

  /** An answer takes its name over, from any reading of it still on its way. */
  private take(as: string, value: unknown): void {
    this.asked.set(as, (this.asked.get(as) ?? 0) + 1);
    this.answers = { ...this.answers, [as]: value };
    const { [as]: _, ...refused } = this.refused;
    this.refused = refused;
  }

  private async ask(channel: string, args: unknown[]): Promise<unknown> {
    const call = this.calls[channel];
    if (!call) throw new Error(`No request here is named ${channel}`);
    return call(...args);
  }
}

const wordsOf = (error: unknown): string =>
  error instanceof Error ? error.message : m.settingsPhoneConnectNotConfirmed();

/** The request with its one hole filled; with nothing held the hole stays, which the computer refuses. */
function filled(value: unknown, row: string | undefined, text: string | undefined): unknown {
  if (row === undefined || text === undefined || typeof value !== "object" || value === null)
    return value;
  if (Array.isArray(value)) return value.map((each) => filled(each, row, text));
  const fields = Object.entries(value);
  if (fields.length === 1 && fields[0]?.[0] === SEALED && fields[0][1] === row) return text;
  return Object.fromEntries(fields.map(([key, each]) => [key, filled(each, row, text)]));
}
