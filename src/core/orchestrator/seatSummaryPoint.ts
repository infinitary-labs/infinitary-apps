import {
  FIRSTMATE_SUMMARY_REOPEN_TOKENS,
  firstmateCompaction,
  summaryCompaction,
} from "../session/compaction";
import type { SessionCompaction } from "../session/session";
import type { SettingsStore } from "../storage/settingsStore";
import { FIRSTMATE_MAX_OUTPUT_TOKENS } from "./seat";

/**
 * Where the first mate's conversation summarizes (INF-17701's plan;
 * docs/firstmate-runaway-hardening.md, "Conversation length"). Under
 * Automatic the point follows the reload: what the conversation held at the
 * first request that carried the whole context after a summary or a fresh
 * start. The seat tells it what happens to the conversation; the session
 * reads the rule from it.
 *
 * Only a summary or a fresh start is measured. A whole context is also sent
 * after a restart or a rewrite of the conversation's files, on top of all the
 * conversation already holds, and that size is no reload.
 *
 * A lower reload than the last one takes effect only while the conversation
 * is still under the point it gives, so a smaller crew never makes an open
 * conversation summarize sooner; past it, the earlier point holds until the
 * next summary.
 */
export class SeatSummaryPoint {
  /** The whole context was read since the summary: the next request holds it. */
  private wholeRead = false;
  /** What the conversation's last request held; unknown after a start or a summary. */
  private held: number | undefined;
  /** The rule the open session last read, and Automatic's floor it was read with. */
  private given: { floor: SessionCompaction; rule: SessionCompaction } | undefined;

  constructor(
    private readonly settings: Pick<
      SettingsStore,
      "getSummaryPoint" | "getFirstmateReload" | "setFirstmateReload"
    >,
  ) {}

  /**
   * A session opened on `conversation`; `resumed` when it carries on one that
   * already held turns. One resumed with no saved reload, as from a build that
   * measured none, keeps the floor until its next summary.
   */
  opened(conversation: string, resumed: boolean): void {
    if (this.settings.getFirstmateReload()?.conversation === conversation) return;
    this.wholeRead = false;
    this.held = undefined;
    this.settings.setFirstmateReload({ conversation, ...(resumed ? {} : { measuring: true }) });
  }

  /** The conversation was folded into a summary: its next whole context is a new reload. */
  folded(): void {
    this.wholeRead = false;
    this.held = undefined;
    const saved = this.settings.getFirstmateReload();
    if (!saved) return;
    const tokens = saved.lower ?? saved.tokens;
    this.settings.setFirstmateReload({
      conversation: saved.conversation,
      ...(tokens === undefined ? {} : { tokens }),
      measuring: true,
    });
  }

  /** The conversation read an input that carried the whole context. */
  wholeContextRead(): void {
    if (this.settings.getFirstmateReload()?.measuring) this.wholeRead = true;
  }

  requestHeld(tokens: number): void {
    this.held = tokens;
    if (!this.wholeRead) return;
    this.wholeRead = false;
    const saved = this.settings.getFirstmateReload();
    if (!saved) return;
    const { conversation, tokens: before } = saved;
    this.settings.setFirstmateReload(
      before === undefined || tokens >= before
        ? { conversation, tokens }
        : { conversation, tokens: before, lower: tokens },
    );
  }

  /** The rule as it stands, which the session that asks now runs under. */
  rule(floor: SessionCompaction): SessionCompaction {
    const rule = this.now(floor);
    this.given = { floor, rule };
    return rule;
  }

  /**
   * The point is now far enough from the one the open session runs under to
   * be worth opening it again. A Claude client takes a new window only at its
   * start; Pi reads the rule at each prompt, so its session is never behind.
   */
  moved(): boolean {
    if (!this.given) return false;
    const point = (rule: SessionCompaction) => rule.maxContextTokens ?? Number.POSITIVE_INFINITY;
    const from = point(this.given.rule);
    const to = point(this.now(this.given.floor));
    return from !== to && Math.abs(from - to) >= FIRSTMATE_SUMMARY_REOPEN_TOKENS;
  }

  private now(floor: SessionCompaction): SessionCompaction {
    this.settle(floor);
    const reload = this.settings.getFirstmateReload()?.tokens;
    return summaryCompaction(this.settings.getSummaryPoint(), firstmateCompaction(reload, floor));
  }

  private settle(floor: SessionCompaction): void {
    const saved = this.settings.getFirstmateReload();
    if (saved?.lower === undefined || this.held === undefined) return;
    const point = firstmateCompaction(saved.lower, floor).maxContextTokens;
    // The last answer's own words are in the conversation too, past what its request held.
    if (point === undefined || this.held + FIRSTMATE_MAX_OUTPUT_TOKENS >= point) return;
    this.settings.setFirstmateReload({ conversation: saved.conversation, tokens: saved.lower });
  }
}
