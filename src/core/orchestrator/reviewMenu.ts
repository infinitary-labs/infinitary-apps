import type { MergeEffect } from "@shared/cards";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { englishOf, said } from "@shared/i18n/said";
import {
  REQUEST_REVIEW_OP,
  type RequestReviewResult,
  type ReviewerSuggestion,
  type ReviewMenuItem,
  type ReviewMenuView,
} from "@shared/reviewMenu";
import { type Forge, type ForgeChange, type ForgePull, isSignInForgeFailure } from "../forge";
import type { ReviewerAccess } from "../forge/forge";
import type { EmittedAction } from "../session/tools";
import type { ChangeChecks } from "./changeChecks";
import type { ChangeContext } from "./changeContext";

/** What the app tells a crewmate about the suggestions it kept (served text, English). */
export type SuggestionOutcome = { kept: ReviewerSuggestion[]; told: string[] };

type Read = { forge: Forge; change: ForgeChange; pull: ForgePull } | { refusal: string };

const sameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The Request review menu of a merge card for an open pull request
 * (docs/forge.md, "Asking for a review from the merge card"). The crewmate
 * ranks who fits; the app holds only typed facts: who may approve, who
 * opened the pull request, who is already asked. The captain's press on the
 * menu's last item is the consent for the one write it sends: marking a draft
 * ready, then asking the ticked people.
 */
export class ReviewMenu {
  constructor(
    private readonly context: ChangeContext,
    private readonly checks: ChangeChecks,
  ) {}

  /**
   * The Request review menu's action for a merge card of the task's own open
   * pull request, which the window draws as a menu and sends its picks on
   * `inf:cards:request-review`, so it is never a card choice. None when the
   * change is another's, its number is not recorded, or its host cannot ask
   * and check reviewers yet (GitHub first).
   */
  actions(taskId: string, merge: MergeEffect, mode: string): EmittedAction[] {
    const number = this.context.options.tasks.get(taskId)?.delivery?.prNumber;
    if (mode !== "merge-pr" || merge.review || number === undefined) return [];
    const located = this.context.locate(taskId);
    if ("said" in located) return [];
    const { forge } = located;
    if (!forge.pull || !forge.requestReviewers || !forge.reviewerAccess) return [];
    return [
      {
        id: "request-review",
        label: m.mergeReviewMenu(),
        menu: "review",
        effect: { kind: "host", op: REQUEST_REVIEW_OP, arg: String(number) },
      },
    ];
  }

  /** What `suggest` tells the crewmate; a failed check says so instead of failing the card. */
  async told(taskId: string, given?: readonly ReviewerSuggestion[]): Promise<string[]> {
    if (!given) return [];
    try {
      return (await this.suggest(taskId, given)).told;
    } catch (caught) {
      // i18n-exempt: served to the crewmate in its tool answer, English
      return [`The reviewer menu could not check the suggestions: ${messageOf(caught)}`];
    }
  }

  /**
   * Keep a crewmate's ranked suggestions for the task's pull request, each
   * checked as able to approve and not its author. What the host would not
   * keep is told back, with who the menu lists instead.
   */
  async suggest(taskId: string, given: readonly ReviewerSuggestion[]): Promise<SuggestionOutcome> {
    const tasks = this.context.options.tasks;
    const record = tasks.get(taskId);
    const number = record?.delivery?.prNumber;
    // i18n-exempt: every line here is served to the crewmate in its tool answer, stays English
    const none = (told: string): SuggestionOutcome => ({ kept: [], told: [told] });
    if (!record || number === undefined)
      // i18n-exempt: served to the crewmate in its tool answer, English
      return none(
        "The reviewer menu needs the task's open pull request, which is not recorded yet.",
      );
    const read = await this.read(taskId, number);
    // i18n-exempt: served to the crewmate in its tool answer, English
    if ("refusal" in read) return none(`The reviewer menu lists no suggestions: ${read.refusal}`);
    const { forge, pull } = read;
    if (!forge.reviewerAccess)
      // i18n-exempt: served to the crewmate in its tool answer, English
      return none(
        `${forge.place ?? "This host"} cannot say who may approve, so the menu lists no suggestions and falls back to who the host would ask.`,
      );
    const told: string[] = [];
    const candidates: ReviewerSuggestion[] = [];
    for (const suggestion of given) {
      if (candidates.some((entry) => sameLogin(entry.login, suggestion.login))) continue;
      if (pull.author && sameLogin(suggestion.login, pull.author.handle))
        // i18n-exempt: served to the crewmate in its tool answer, English
        told.push(`@${suggestion.login} opened this pull request and cannot review it.`);
      else candidates.push(suggestion);
    }
    const access = candidates.length
      ? await forge.reviewerAccess(candidates.map((entry) => entry.login))
      : {};
    const kept = candidates.filter((entry) => {
      const verdict = access[entry.login] ?? "unknown";
      if (verdict === "able") return true;
      // i18n-exempt: served to the crewmate in its tool answer, English
      told.push(
        verdict === "cannot"
          ? `@${entry.login} cannot approve pull requests in this project (it takes write access).`
          : `The host did not say whether @${entry.login} can approve.`,
      );
      return false;
    });
    if (told.length)
      // i18n-exempt: served to the crewmate in its tool answer, English
      told.push(
        kept.length
          ? `The menu lists ${formatList(kept.map((entry) => `@${entry.login}`))}. Name others who can approve in reviewers if you want more.`
          : "The menu lists no suggestions. Name people who can approve in reviewers.",
      );
    const before = record.delivery?.reviewMenu;
    tasks.delivery.recordChangeEvidence(taskId, {
      reviewMenu: {
        number,
        suggestions: kept,
        ...(before?.number === number && before.requested ? { requested: before.requested } : {}),
      },
    });
    return { kept, told };
  }

  /** What the menu lists now for the task's pull request `number`. */
  async view(taskId: string, number: number): Promise<ReviewMenuView> {
    const read = await this.read(taskId, number);
    if ("refusal" in read) return { draft: false, from: "host", items: [], refusal: read.refusal };
    const { forge, change, pull } = read;
    const asked = askedOf(pull);
    const kept = this.context.options.tasks.get(taskId)?.delivery?.reviewMenu;
    const crew = kept?.number === number ? kept.suggestions : [];
    const isAsked = (login: string) => asked.some((name) => sameLogin(name, login));
    const items: ReviewMenuItem[] = crew.map((entry) => ({
      login: entry.login,
      why: entry.why,
      asked: isAsked(entry.login),
    }));
    // Without the crewmate's list the menu offers the host's own names, checked as able like a suggestion.
    const fallback = crew.length
      ? []
      : hostNames(pull).filter((name) => !(pull.author && sameLogin(name, pull.author.handle)));
    let able: Record<string, ReviewerAccess> = {};
    try {
      if (fallback.length) able = (await forge.reviewerAccess?.(fallback)) ?? {};
    } catch {
      able = {};
    }
    for (const login of fallback)
      if (isAsked(login) || able[login] === "able") items.push({ login, asked: isAsked(login) });
    // People already asked stay in the list, ticked and dim.
    for (const login of asked)
      if (!items.some((item) => sameLogin(item.login, login))) items.push({ login, asked: true });
    return {
      draft: change.draft === true || pull.readiness === "draft",
      from: crew.length ? "crew" : "host",
      items,
      head: pull.headSha,
    };
  }

  /**
   * The captain's press: mark a draft ready, then ask each person. Every
   * login is checked again as able, not the author and not yet asked, before
   * anything is written, so a handle typed under Someone else passes the
   * same rule as a suggestion. `seen` is the head the displayed menu was read
   * at and `current` says whether the card the press came from is still that
   * offer; both are checked against a fresh read of the pull request right
   * before each write. A draft's ready step can itself ask code owners, so
   * the outstanding requests are read again after it and only people still
   * new are sent. Only people the host reads back as asked are reported, and
   * a ready step that stands is reported even when the asking fails.
   */
  async request(
    taskId: string,
    number: number,
    logins: readonly string[],
    seen: { head: string; draft: boolean },
    current: () => boolean = () => true,
  ): Promise<RequestReviewResult> {
    const refuse = (refusal: string): RequestReviewResult => ({ requested: [], refusal });
    const read = await this.read(taskId, number);
    if ("refusal" in read) return refuse(read.refusal);
    const { forge, change, pull } = read;
    if (!forge.requestReviewers || !forge.reviewerAccess)
      return refuse(m.mergeReviewHostCannot({ place: forge.place ?? "" }));
    const tasks = this.context.options.tasks;
    const recorded = tasks.get(taskId)?.delivery?.headSha;
    if (!current() || pull.headSha !== seen.head || (recorded && pull.headSha !== recorded))
      return refuse(m.mergeReviewCardOld());
    const picks: string[] = [];
    for (const login of logins)
      if (!picks.some((pick) => sameLogin(pick, login))) picks.push(login);
    const asked = askedOf(pull);
    const problems: string[] = [];
    const fresh = picks.filter((login) => {
      if (pull.author && sameLogin(login, pull.author.handle)) {
        problems.push(m.mergeReviewIsAuthor({ who: `@${login}` }));
        return false;
      }
      return !asked.some((name) => sameLogin(name, login));
    });
    let able: string[];
    try {
      const access = fresh.length ? await forge.reviewerAccess(fresh) : {};
      able = fresh.filter((login) => {
        if (access[login] === "able") return true;
        problems.push(m.mergeReviewCannotApprove({ who: `@${login}` }));
        return false;
      });
    } catch (caught) {
      return refuse(m.mergeReviewFailed({ message: messageOf(caught) }));
    }
    // Nothing changes on the host unless someone new can be asked.
    if (able.length === 0)
      return refuse(problems.length ? problems.join(" ") : m.mergeReviewNothingNew());
    const draft = change.draft === true || pull.readiness === "draft";
    // The press consented to the effect it displayed: a pull request returned to draft since then is not marked ready by it.
    if (draft && !seen.draft) return refuse(m.mergeReviewCardOld());
    if (draft && !forge.markReady)
      return refuse(m.mergeReviewHostCannot({ place: forge.place ?? "" }));
    // The press is the consent; what can still change is whether the offer stands.
    const send = () => {
      if (!current()) throw new Error(m.mergeReviewCardOld());
    };
    // The offer and head are read once more, from the host, right before each write.
    const stands = async (): Promise<ForgePull | string> => {
      if (!current()) return m.mergeReviewCardOld();
      const latest = await this.observe(taskId, forge, number);
      if (!latest) return m.mergeReviewFailed({ message: m.mergeReviewUncertain() });
      if (latest.state !== "open" || latest.merged) return m.mergeReviewGone();
      if (latest.headSha !== seen.head || !current()) return m.mergeReviewCardOld();
      return latest;
    };
    const newOf = (on: ForgePull) =>
      able.filter((login) => !askedOf(on).some((name) => sameLogin(name, login)));
    let latest = await stands();
    if (typeof latest === "string") return refuse(latest);
    let still = newOf(latest);
    // Anyone asked since the read needs no second request, and without a new person nothing is written.
    if (still.length === 0) return refuse(m.mergeReviewNothingNew());
    const ctx = { taskId, forge, change, number, able, head: seen.head, wasDraft: draft };
    let ready = false;
    let confirmed: string[] = [];
    try {
      if (draft && latest.readiness === "draft") {
        const marked = await forge.markReady?.(change, send);
        // GitHub answers an already-ready pull request without a draft flag.
        if (marked?.draft === true)
          return refuse(
            m.mergeReviewFailed({ message: m.mergeReviewNotReady({ place: forge.place ?? "" }) }),
          );
        ready = true;
        // The ready step can ask code owners itself: read who is outstanding now.
        latest = await stands();
        if (typeof latest === "string")
          return this.settled(ctx, ready, confirmed, latest, problems);
        still = newOf(latest);
      }
      if (still.length) {
        const listed = await forge.requestReviewers(change, still, send);
        confirmed = still.filter((login) => listed.some((name) => sameLogin(name, login)));
      }
    } catch (caught) {
      return this.settled(
        ctx,
        ready,
        confirmed,
        m.mergeReviewFailed({ message: messageOf(caught) }),
        problems,
      );
    }
    return this.settled(ctx, ready, confirmed, undefined, problems);
  }

  /**
   * Reads the host again and reports what stands: the picks it lists as
   * asked, whether the draft is now ready, and in words what did not happen.
   * What the host confirmed in its own answers is kept even when the reread
   * fails; an unreadable host leaves the rest uncertain, said so before
   * another send. Records are kept at the version that was pressed.
   */
  private async settled(
    ctx: {
      taskId: string;
      forge: Forge;
      change: ForgeChange;
      number: number;
      able: readonly string[];
      head: string;
      wasDraft: boolean;
    },
    markedReady: boolean,
    confirmed: readonly string[],
    failure: string | undefined,
    problems: readonly string[] = [],
  ): Promise<RequestReviewResult> {
    const { taskId, forge, change, number, able, head, wasDraft } = ctx;
    const tasks = this.context.options.tasks;
    const place = forge.place ?? "";
    const after = await this.observe(taskId, forge, number);
    const notes = [...(failure ? [failure] : []), ...problems];
    // Only the pressed version's own reading speaks for this press; a pull request that moved leaves the rest uncertain.
    const sameVersion = after !== undefined && after.headSha === head;
    const outstanding = after && sameVersion ? askedOf(after) : [];
    const who = able.filter(
      (login) =>
        confirmed.some((name) => sameLogin(name, login)) ||
        outstanding.some((name) => sameLogin(name, login)),
    );
    // A ready step the host did not answer for still stands when the reread says the draft is ready.
    const ready =
      wasDraft &&
      (markedReady || (sameVersion && after !== undefined && after.readiness !== "draft"));
    const missing = able.filter((login) => !who.includes(login));
    if (!sameVersion) notes.push(m.mergeReviewUncertain());
    else if (!failure && missing.length)
      notes.push(
        who.length === 0
          ? m.mergeReviewNotListed({ place })
          : m.mergeReviewSomeNotListed({
              who: formatList(missing.map((login) => `@${login}`)),
              place,
            }),
      );
    if (failure && ready && who.length === 0)
      notes.splice(0, 1, m.mergeReviewReadyNotAsked({ message: failure }));
    if (who.length)
      tasks.delivery.recordChangeEvidence(taskId, {
        reviewMenu: {
          number,
          suggestions: tasks.get(taskId)?.delivery?.reviewMenu?.suggestions ?? [],
          requested: { logins: who, head, at: this.context.now() },
        },
      });
    const label = forge.label(change);
    const fact = who.length
      ? said("mergeReviewRequested", {
          change: label,
          place,
          who: formatList(who.map((login) => `@${login}`)),
        })
      : ready
        ? said("mergeReviewMarkedReady", { change: label, place })
        : undefined;
    if (fact)
      tasks.note(taskId, englishOf(fact), {
        news: true,
        feed: true,
        actor: "host",
        data: { feedLine: true, said: fact },
      });
    return {
      requested: who,
      ...(ready ? { ready: true } : {}),
      ...(!sameVersion ? { uncertain: true } : {}),
      ...(notes.length ? { refusal: notes.join(" ") } : {}),
    };
  }

  private async observe(
    taskId: string,
    forge: Forge,
    number: number,
  ): Promise<ForgePull | undefined> {
    const after = await forge.pull?.(number).catch(() => undefined);
    if (after) this.checks.observeReview(taskId, after);
    return after;
  }

  private async read(taskId: string, number: number): Promise<Read> {
    const located = this.context.locate(taskId);
    if ("said" in located) return { refusal: located.said };
    const { forge, branch } = located;
    if (!forge.pull) return { refusal: m.mergeReviewHostCannot({ place: forge.place ?? "" }) };
    try {
      const [change, pull] = await Promise.all([
        forge.changeFor(branch, { number }),
        forge.pull(number),
      ]);
      if (!change || change.number !== number || pull.state !== "open" || pull.merged)
        return { refusal: m.mergeReviewGone() };
      return { forge, change, pull };
    } catch (caught) {
      return {
        refusal: isSignInForgeFailure(caught)
          ? messageOf(caught)
          : m.mergeReviewFailed({ message: messageOf(caught) }),
      };
    }
  }
}

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** The people the host lists as asked and not yet answered. */
function askedOf(pull: ForgePull): string[] {
  return (pull.requestedReviewers ?? pull.review?.waitsOn ?? [])
    .filter((who) => !who.team)
    .map((who) => who.name);
}

/** Who the host would ask when the crewmate named no one: its code owners and asked reviewers. */
function hostNames(pull: ForgePull): string[] {
  const names = [...(pull.review?.asks ?? []), ...(pull.review?.waitsOn ?? [])]
    .filter((who) => !who.team)
    .map((who) => who.name);
  return names.filter((name, at) => names.findIndex((other) => sameLogin(other, name)) === at);
}
