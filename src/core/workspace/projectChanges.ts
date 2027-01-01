import { createHash, randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { ACTIONS, type ActionActor, type ActionName, isProjectChange } from "@shared/actions";
import { batchBranchName } from "@shared/batchBranchName";
import { BATCH_GAP_WORDS } from "@shared/batches";
import { type Card, FIRSTMATE_CARD_META } from "@shared/cards";
import { CONTRIBUTION_WORDS } from "@shared/contributions";
import { DEFAULT_CONTRIBUTOR_DISCLOSURE } from "@shared/contributorDisclosure";
import { type CostLimit, formatUsd } from "@shared/costLimit";
import { DECISION_CARDS_WORDS, decisionCardsOf } from "@shared/decisionCards";
import type { DeviceView } from "@shared/devices";
import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import { cardWordsMark, englishOf, type Said, said, saidMark } from "@shared/i18n/said";
import type { CoreInvokeChannel } from "@shared/ipc";
import { AUTOMATIC_COMPUTER, AUTOMATIC_WORD, type PlacementRequirements } from "@shared/placement";
import {
  opensPullRequest,
  placeChange,
  type RepoMoveTarget,
  type RepoPolicyPatch,
  type RepoView,
  RUNS_ON_THIS_MAC,
  reviewGateOn,
  STALE_PROJECT_CHANGE,
} from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { runsInLabel } from "@shared/runsInWords";
import { devicePlace } from "@shared/signIns";
import { AUTONOMY_WORDS, PROJECT_DELIVERY_WORDS, RIGOR_WORDS } from "@shared/vocabulary";
import { resolveTakingWork } from "@shared/workComputer";
import { parseWithZodRefusal } from "@shared/zodRefusal";
import { z } from "zod";
import type { BatchNames } from "../batches/batchNames";
import type { CoreDispatch } from "../dispatcher";
import { escapeCardText } from "../orchestrator/cardText";
import type { WakeFacts } from "../orchestrator/wakes";
import { actionRequest, actionValue } from "../pi/appTools";
import type { RepoRegistry } from "./repoRegistry";
import {
  MOVE_CARD_SAID,
  type MoveImpact,
  moveFingerprint,
  namesSaid,
  type RepositoryMove,
} from "./repositoryMove";

const names = ["project-settings", "project-runs-on", "project-move"] as const;
const offerSchema = z.object({
  token: z.string(),
  action: z.enum(names),
  value: z.record(z.string(), z.unknown()),
  before: z.unknown(),
  title: z.string(),
  /** The projects of a card that lists several; `value` then names none. */
  projects: z.array(z.object({ id: z.string(), name: z.string(), before: z.unknown() })).optional(),
});
type Offer = z.infer<typeof offerSchema>;

/** One path for project changes: exact captain words, or an app-written exact-change card. */
export class ProjectChanges {
  private dispatch: CoreDispatch | undefined;
  private readonly consumed = new Set<string>();
  constructor(
    private readonly options: {
      repos: RepoRegistry;
      /** Refuses a batch branch name the project's files are not ready for, before a card offers it. */
      batchNames?: Pick<BatchNames, "prepare">;
      devices: () => readonly DeviceView[];
      /**
       * What a move of repositories takes along, for its card (INF-5005): the
       * tasks that join, and how many automations are about a project it
       * empties.
       */
      joining?: (move: RepositoryMove) => MoveImpact;
      raiseCard: (
        card: Omit<Card, "author" | "priority" | "status" | "createdAt">,
        options?: { note?: boolean },
      ) => void;
      /** The offer an open card's Apply change holds, and the way to take that card down. */
      standing?: (cardId: string) => string | undefined;
      withdrawCard?: (cardId: string, reason: string) => void;
      tell: (facts: Extract<WakeFacts, { kind: "project-change" }>) => void;
    },
  ) {}
  bindDispatch(dispatch: CoreDispatch): void {
    this.dispatch = dispatch;
  }

  async request(
    action: ActionName,
    raw: unknown,
    actor: ActionActor,
    /** The app's own look found the folder's address differs; nobody asked. */
    found?: "folder-address",
  ): Promise<{ text: string; cardId?: string }> {
    if (!isProjectChange(action)) throw new Error("Not a project change.");
    const line = ACTIONS[action];
    const parsed = parseWithZodRefusal(line.value, raw, { prefix: "value" }) as Record<
      string,
      unknown
    >;
    const dispatch = this.ready();
    if (action === "project-move") return this.requestMove(parsed, actor);
    const { repoIds, ...value } = parsed;
    if (repoIds) {
      const ids = [...new Set(repoIds as string[])];
      if (ids.length > 1) return this.requestMany(action as ManyAction, ids, value, actor);
      value.repoId = ids[0];
    }
    const before = await this.prepare(action, value);
    // A normal card choice is not authority for a different change. Only
    // the host button below applies the exact stored patch. A destination
    // discovered in git, or a switch between the original project and the
    // fork, always needs that button, even on exact captain words: the
    // captain chose to see both targets first (INF-5349). Their words apply
    // any other change at any other wake, relayed or sent mid-turn (INF-751).
    const address = action === "project-settings" && placeChange(value.changes as RepoPolicyPatch);
    if (!address && onWords(actor)) {
      const args = await actionRequest(dispatch, action, value);
      await dispatch(line.change as CoreInvokeChannel, args, actor);
      return {
        text: JSON.stringify({
          action,
          current: actionValue(action, await dispatch(line.current as CoreInvokeChannel, [])),
        }),
      };
    }
    const repo = this.options.repos.get(value.repoId as string);
    if (!repo) throw new Error("That project is no longer here.");
    const title = `Change ${repo.name}?`;
    const offer: Offer = {
      token: randomUUID(),
      action: action as Offer["action"],
      value,
      before,
      title,
    };
    const cardId = `card-project-change-${action}-${repo.id}`;
    this.options.raiseCard({
      id: cardId,
      title,
      meta: FIRSTMATE_CARD_META,
      body:
        found === "folder-address"
          ? `${saidMark(said("projectsAddressDiffers"), "p")}${changeRows(offer, this.options.devices())}${saidMark(said("projectsAddressKept"), "p")}`
          : `<p>Your first mate asks for this project change. Nothing changes until you click Apply change.</p>${changeRows(offer, this.options.devices())}<p>Your project keeps its history and key.</p>`,
      actions: [
        {
          id: `apply-${offer.token}`,
          label: "Apply change",
          default: true,
          variant: "primary",
          effect: { kind: "host", op: "apply-project-change", arg: JSON.stringify(offer) },
        },
        {
          id: `not-now-${offer.token}`,
          label: "Not now",
          variant: "ghost",
          effect: { kind: "host", op: "decline-project-change", arg: JSON.stringify(offer) },
        },
      ],
    });
    return {
      cardId,
      text: `The app's exact-change card is up (${cardId}). Nothing changes until the captain clicks Apply change. Do not write another card or start work that needs the change; you hear how they answered.`,
    };
  }

  async apply(arg: string | undefined): Promise<void> {
    const offer = this.claim(arg);
    if (!offer) return;
    if (offer.projects) return this.applyMany(offer, offer.projects);
    try {
      if (offer.action === "project-move") {
        const dispatch = this.ready();
        // The card's digest goes with the move, which compares it in the
        // same run as its write (`moveRepositories`).
        const args = (await actionRequest(dispatch, offer.action, offer.value)) as unknown[];
        await dispatch("inf:repos:move", [...args, offer.before], { kind: "captain" });
      } else await this.applyOne(offer.action, offer.value, offer.before);
      this.options.tell({ kind: "project-change", outcome: "applied", title: offer.title });
    } catch (error) {
      this.options.tell({
        kind: "project-change",
        outcome: "failed",
        title: offer.title,
        reason: reasonOf(error),
      });
    }
  }
  /** One project's stored patch, refused where its record moved since the card read it. */
  private async applyOne(
    action: ManyAction,
    value: Record<string, unknown>,
    before: unknown,
  ): Promise<void> {
    const dispatch = this.ready();
    if (!isDeepStrictEqual(before, await this.current(action, value)))
      throw new Error(STALE_PROJECT_CHANGE);
    const args = await actionRequest(dispatch, action, value);
    // A one-project change rechecks its row in dispatch.
    await dispatch(ACTIONS[action].change as CoreInvokeChannel, args, {
      kind: "captain",
      projectBefore: before,
    });
  }
  /**
   * One project at a time, so one that changed or is refused leaves the rest
   * applied. The skipped ones go on a note for the captain and to the first mate.
   */
  private async applyMany(offer: Offer, projects: NonNullable<Offer["projects"]>): Promise<void> {
    const skipped: Skipped[] = [];
    for (const project of projects) {
      try {
        await this.applyOne(
          offer.action as ManyAction,
          { ...offer.value, repoId: project.id },
          project.before,
        );
      } catch (error) {
        const reason = reasonOf(error);
        skipped.push({
          name: project.name,
          reason,
          ...(reason === STALE_PROJECT_CHANGE ? { words: said("projectsChangeStale") } : {}),
        });
      }
    }
    if (skipped.length) {
      const title = said("projectsChangeSkippedTitle", { count: skipped.length });
      this.options.raiseCard(
        {
          id: `card-project-change-skipped-${offer.token}`,
          title: englishOf(title),
          meta: FIRSTMATE_CARD_META,
          body: `${cardWordsMark([title])}${skippedBody(skipped)}`,
          actions: [],
        },
        { note: true },
      );
    }
    this.options.tell({
      kind: "project-change",
      outcome: skipped.length === projects.length ? "failed" : "applied",
      title: offer.title,
      ...(skipped.length ? { reason: skippedWords(skipped) } : {}),
    });
  }
  decline(arg: string | undefined): void {
    const offer = this.claim(arg);
    if (offer)
      this.options.tell({ kind: "project-change", outcome: "not-now", title: offer.title });
  }

  /** Notice only: git never changes the saved address or the API write fence. */
  async inspect(repoId: string): Promise<void> {
    const repo = this.options.repos.get(repoId);
    if (!repo || repo.kind === "personal") return;
    // A missing folder says nothing about the address, and a task bound for
    // another computer needs no folder here (INF-572). The look is never
    // made on the main thread: a folder on a volume that stopped answering
    // must not hold the app (INF-4622).
    const here = await access(repo.path).then(
      () => true,
      () => false,
    );
    if (!here) return;
    const origin = await this.options.repos.detectedOrigin(repoId);
    if (origin !== repo.origin)
      await this.request(
        "project-settings",
        { repoId, changes: { origin, ...(!origin ? { delivery: "local-only" } : {}) } },
        { kind: "firstmate", wake: "other" },
        "folder-address",
      );
  }
  async inspectAll(): Promise<void> {
    for (const repo of this.options.repos.list()) {
      try {
        await this.inspect(repo.id);
      } catch {
        /* An unreadable folder is not evidence for a different address. */
      }
    }
  }
  /** What one project's change is checked against before anything applies or is offered. */
  private async prepare(action: ActionName, value: Record<string, unknown>): Promise<unknown> {
    const before = await this.current(action, value);
    if (action === "project-settings") {
      const patch = value.changes as RepoPolicyPatch;
      if (patch.origin === null && patch.delivery === undefined) patch.delivery = "local-only";
      if (
        opensPullRequest(patch.delivery ?? (before as RepoView).delivery) &&
        !(patch.origin === undefined ? (before as RepoView).origin : patch.origin)
      )
        throw new Error(
          "This project is kept on this computer. Approve where it lives before choosing pull requests.",
        );
    }
    if (action === "project-runs-on" && typeof value.deviceId === "string") {
      const resolved = resolveTakingWork(value.deviceId, this.options.devices());
      value.deviceId = resolved === RUNS_ON_THIS_MAC ? null : resolved;
    }
    if (action === "project-settings") {
      await this.options.repos.checkDetails(
        value.repoId as string,
        value.changes as RepoPolicyPatch,
      );
      const { batchBranch, batchBranchRules } = value.changes as RepoPolicyPatch;
      if (batchBranch !== undefined)
        await this.options.batchNames?.prepare(value.repoId as string, {
          batchBranch,
          batchBranchRules,
        });
    }
    return before;
  }

  /**
   * The same change for several projects (GitHub issue 3290): one card lists
   * each with what it has now and what the click gives it. Where a project
   * lives, and its folder, stay one project's card.
   */
  private async requestMany(
    action: ManyAction,
    ids: readonly string[],
    value: Record<string, unknown>,
    actor: ActionActor,
  ): Promise<{ text: string; cardId?: string }> {
    const changes = value.changes as RepoPolicyPatch | undefined;
    if (changes && (placeChange(changes) || changes.path !== undefined))
      throw new Error(
        "origin, path and contributionDestination change one project at a time: call again with repoId.",
      );
    const projects: { id: string; name: string; before: unknown; value: typeof value }[] = [];
    // A project that has the value already, or cannot take it, is listed and left as it is.
    const left: Skipped[] = [];
    for (const id of ids) {
      const name = this.options.repos.get(id)?.name ?? id;
      // Preparing fills a copy: each project's request starts from what was asked.
      const own = structuredClone({ ...value, repoId: id });
      try {
        const before = await this.prepare(action, own);
        const rows = detailRows({ action, value: own, before }, this.options.devices());
        if (rows.every((row) => row.same)) {
          const words = said("projectsChangeAlready");
          left.push({ name, reason: englishOf(words), words });
        } else projects.push({ id, name, before, value: own });
      } catch (error) {
        left.push({ name, reason: reasonOf(error) });
      }
    }
    // i18n-exempt: served to the first mate, a model, never shown
    if (!projects.length) return { text: `No project would change. ${skippedWords(left)}` };
    if (onWords(actor)) {
      const skipped = [...left];
      for (const project of projects) {
        try {
          const dispatch = this.ready();
          const args = await actionRequest(dispatch, action, project.value);
          await dispatch(ACTIONS[action].change as CoreInvokeChannel, args, actor);
        } catch (error) {
          skipped.push({ name: project.name, reason: reasonOf(error) });
        }
      }
      const dispatch = this.ready();
      return {
        text: JSON.stringify({
          action,
          ...(skipped.length
            ? { notChanged: skipped.map(({ name, reason }) => ({ name, reason })) }
            : {}),
          current: actionValue(
            action,
            await dispatch(ACTIONS[action].current as CoreInvokeChannel, []),
          ),
        }),
      };
    }
    const titleSaid = said("projectsChangeTitle", {
      projects: namesSaid(projects.map((project) => project.name)),
    });
    const apply = said("projectsChangeApply");
    const notNow = said("projectsMoveNotNow");
    const { repoId: _one, ...shared } = projects[0]?.value ?? value;
    const offer: Offer = {
      token: randomUUID(),
      action,
      value: shared,
      // Each project keeps its own.
      before: null,
      title: englishOf(titleSaid),
      projects: projects.map(({ id, name, before }) => ({ id, name, before })),
    };
    const digest = createHash("sha256")
      .update(
        projects
          .map((project) => project.id)
          .sort()
          .join("\n"),
      )
      .digest("hex")
      .slice(0, 12);
    const cardId = `card-project-change-${action}-many-${digest}`;
    this.options.raiseCard({
      id: cardId,
      title: offer.title,
      meta: FIRSTMATE_CARD_META,
      body: `${cardWordsMark([titleSaid, apply, notNow])}${manyBody(offer, this.options.devices(), left)}`,
      actions: [
        {
          id: `apply-${offer.token}`,
          label: englishOf(apply),
          default: true,
          variant: "primary",
          effect: { kind: "host", op: "apply-project-change", arg: JSON.stringify(offer) },
        },
        {
          id: `not-now-${offer.token}`,
          label: englishOf(notNow),
          variant: "ghost",
          effect: { kind: "host", op: "decline-project-change", arg: JSON.stringify(offer) },
        },
      ],
    });
    for (const { id } of projects) this.replaceOwnCard(action, id, shared);
    return {
      cardId,
      // i18n-exempt: served to the first mate, a model, never shown
      text: `The app's exact-change card for ${projects.length} projects is up (${cardId}). Nothing changes until the captain clicks Apply change. Do not write another card or start work that needs the change; you hear how they answered.${left.length ? ` Listed on it and left as is. ${skippedWords(left)}` : ""}`,
    };
  }

  /** A project's own card asking for this same change goes: the shared one asks it now. */
  private replaceOwnCard(action: ManyAction, repoId: string, value: Record<string, unknown>): void {
    const cardId = `card-project-change-${action}-${repoId}`;
    const arg = this.options.standing?.(cardId);
    if (arg && isDeepStrictEqual(offerSchema.parse(JSON.parse(arg)).value, { ...value, repoId }))
      this.options.withdrawCard?.(cardId, "replaced");
  }

  /**
   * A move of repositories (INF-5005): exact captain words apply it at
   * once; otherwise one app-written card per target project asks, with
   * Apply move and Not now only.
   */
  private async requestMove(
    value: Record<string, unknown>,
    actor: ActionActor,
  ): Promise<{ text: string; cardId?: string }> {
    const dispatch = this.ready();
    const plan = this.options.repos.planMove(
      value.repoIds as string[],
      value.project as RepoMoveTarget,
    );
    if (onWords(actor)) {
      const args = await actionRequest(dispatch, "project-move", value);
      await dispatch("inf:repos:move", args, actor);
      return {
        text: JSON.stringify({
          action: "project-move",
          current: actionValue("project-move", await dispatch("inf:projects:list", [])),
        }),
      };
    }
    const joining = this.options.joining?.(plan) ?? { tasks: [], automations: 0, fileRules: 0 };
    const titleSaid = MOVE_CARD_SAID.title(plan);
    const title = englishOf(titleSaid);
    const offer: Offer = {
      token: randomUUID(),
      action: "project-move",
      value,
      before: moveFingerprint(plan, joining),
      title,
    };
    const cardId = `card-project-change-project-move-${plan.target.kind === "new" ? `own-${plan.target.repoId}` : plan.target.id}`;
    this.options.raiseCard({
      id: cardId,
      title,
      meta: FIRSTMATE_CARD_META,
      body: `${cardWordsMark([titleSaid, MOVE_CARD_SAID.apply, MOVE_CARD_SAID.notNow])}${moveBody(plan, joining)}`,
      actions: [
        {
          id: `apply-${offer.token}`,
          label: englishOf(MOVE_CARD_SAID.apply),
          default: true,
          variant: "primary",
          effect: { kind: "host", op: "apply-project-change", arg: JSON.stringify(offer) },
        },
        {
          id: `not-now-${offer.token}`,
          label: englishOf(MOVE_CARD_SAID.notNow),
          variant: "ghost",
          effect: { kind: "host", op: "decline-project-change", arg: JSON.stringify(offer) },
        },
      ],
    });
    return {
      cardId,
      text: `The app's move card is up (${cardId}). Nothing moves until the captain clicks Apply move. Do not write another card or start work that needs the move; you hear how they answered.`,
    };
  }

  private ready(): CoreDispatch {
    if (!this.dispatch) throw new Error("Project changes are not ready yet.");
    return this.dispatch;
  }
  private async current(action: ActionName, value: Record<string, unknown>): Promise<unknown> {
    const current = await this.ready()(ACTIONS[action].current as CoreInvokeChannel, []);
    const repo = (current as RepoView[]).find((r) => r.id === value.repoId);
    if (!repo) throw new Error("That project is no longer here.");
    if (repo.kind === "personal") throw new Error("The personal workspace's settings stay fixed.");
    return repo;
  }
  private claim(arg: string | undefined): Offer | undefined {
    if (!arg) return;
    const offer = offerSchema.parse(JSON.parse(arg));
    if (this.consumed.has(offer.token)) return;
    this.consumed.add(offer.token);
    return offer;
  }
}

type ManyAction = "project-settings" | "project-runs-on";
/** `reason` is what the first mate reads; `words` is the captain's, where the app wrote it. */
type Skipped = { name: string; reason: string; words?: Said };

/** The captain's exact words named this change, so no card asks for it. */
function onWords(actor: ActionActor): boolean {
  return (
    actor.kind === "firstmate" &&
    actor.wake !== "captain-choice" &&
    actor.projectWords === true &&
    !!actor.evidence?.trim()
  );
}
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function skippedWords(skipped: readonly Skipped[]): string {
  // i18n-exempt: a wake served to the first mate, never shown
  return `Not changed: ${skipped.map(({ name, reason }) => `${name}: ${reason}`).join(" ")}`;
}
function skippedBody(skipped: readonly Skipped[]): string {
  const rows = skipped
    .map(
      ({ name, reason, words }) =>
        `<tr><th>${escapeCardText(name)}</th>${words ? saidMark(words, "td") : `<td>${escapeCardText(reason)}</td>`}</tr>`,
    )
    .join("");
  return `<table><thead><tr>${saidMark(said("projectsChangeColumnProject"), "th")}${saidMark(said("projectsChangeColumnWhy"), "th")}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** The several-project card's body: one row for each project and detail. */
function manyBody(offer: Offer, devices: readonly DeviceView[], left: readonly Skipped[]): string {
  const projects = offer.projects ?? [];
  const rows = projects
    .flatMap((project) =>
      detailRows(
        { ...offer, value: { ...offer.value, repoId: project.id }, before: project.before },
        devices,
      ).map(
        (row) =>
          `<tr><th>${escapeCardText(project.name)}</th><td>${escapeCardText(row.label)}</td><td class="inf-mono">${escapeCardText(row.now)}</td><td class="inf-mono">${escapeCardText(row.after)}</td></tr>`,
      ),
    )
    .join("");
  const head = (
    [
      "projectsChangeColumnProject",
      "projectsChangeColumnDetail",
      "projectsChangeColumnNow",
      "projectsMoveColumnAfter",
    ] as const
  )
    .map((name) => saidMark(said(name), "th"))
    .join("");
  return `${saidMark(said("projectsChangeAsks", { count: projects.length }), "p")}<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>${saidMark(said("projectsChangeKeeps"), "p")}${left.length ? `${saidMark(said("projectsChangeNotChanged"), "p")}${skippedBody(left)}` : ""}`;
}

/**
 * The move card's body (the design skill's ChangeCard, INF-5005): the
 * repositories with their project now and after the click, then what goes
 * with them - the tasks with their keys, the automations, the directions -
 * and the rows that leave the project list.
 */
function moveBody(plan: RepositoryMove, joining: MoveImpact): string {
  // Every run of the app's own words is a saved fact (`saidMark`), worded in
  // the language of whoever draws the card; names and keys fill them as
  // they are.
  const sources = new Map(plan.sources.map((source) => [source.id, source]));
  const key = plan.target.key;
  const after =
    plan.target.kind === "existing"
      ? escapeCardText(`${plan.target.name} (${key})`)
      : saidMark(
          plan.target.kind === "revive"
            ? said("projectsMoveAfterRevive", { key })
            : said("projectsMoveAfterNew", { key }),
        );
  const rows = plan.repos
    .map((repo) => {
      const from = sources.get(repo.from);
      const now = from ? `${from.name} (${from.key})` : "";
      return `<tr><th>${escapeCardText(repo.name)}</th><td class="inf-mono">${escapeCardText(now)}</td><td class="inf-mono">${after}</td></tr>`;
    })
    .join("");
  const project = plan.target.name;
  const open = joining.tasks.filter((task) => task.status === "open" || task.status === "active");
  const closed = joining.tasks.length - open.length;
  const parts: string[] = [];
  if (!open.length && !closed) parts.push(saidMark(said("projectsMoveNoTask"), "p"));
  else {
    parts.push(
      open.length
        ? saidMark(said("projectsMoveOpenTasks", { count: open.length, project }), "p")
        : saidMark(said("projectsMoveNoOpenTask"), "p"),
    );
    if (open.length)
      parts.push(
        `<ul>${open
          .map(
            (task) =>
              `<li><span class="inf-mono">${escapeCardText(task.key)}</span> ${escapeCardText(task.title)}</li>`,
          )
          .join("")}</ul>`,
      );
    if (closed) parts.push(saidMark(said("projectsMoveFinishedTasks", { count: closed }), "p"));
  }
  if (joining.automations)
    parts.push(
      saidMark(said("projectsMoveAutomations", { count: joining.automations, project }), "p"),
    );
  if (joining.fileRules)
    parts.push(saidMark(said("projectsMoveFileRules", { count: joining.fileRules, project }), "p"));
  if (joining.runbooks)
    parts.push(saidMark(said("projectsMoveRunbooks", { count: joining.runbooks, project }), "p"));
  if (joining.panels)
    parts.push(saidMark(said("projectsMovePanels", { count: joining.panels, project }), "p"));
  if (plan.target.kind === "existing")
    parts.push(saidMark(said("projectsMoveDirections", { project }), "p"));
  const leaving = plan.sources.filter((source) => source.empties);
  if (leaving.length)
    parts.push(
      saidMark(said("projectsMoveLeaves", { count: leaving.length }), "p"),
      `<ul>${leaving
        .map(
          (source) =>
            `<li>${escapeCardText(source.name)} (<span class="inf-mono">${escapeCardText(source.key)}</span>)</li>`,
        )
        .join("")}</ul>`,
    );
  return `${saidMark(said("projectsMoveAsks", { count: plan.repos.length }), "p")}<table><thead><tr>${saidMark(said("projectsMoveColumnRepository"), "th")}${saidMark(said("projectsMoveColumnNow"), "th")}${saidMark(said("projectsMoveColumnAfter"), "th")}</tr></thead><tbody>${rows}</tbody></table>${saidMark(said("projectsMoveKeeps"), "p")}${parts.join("")}`;
}

function changeRows(offer: Offer, devices: readonly DeviceView[]): string {
  const rows = detailRows(offer, devices)
    .map(
      (row) =>
        `<tr><th>${escapeCardText(row.label)}</th><td class="inf-mono">${escapeCardText(row.now)}</td><td class="inf-mono">${escapeCardText(row.after)}</td></tr>`,
    )
    .join("");
  return `<table><thead><tr><th>Detail</th><th>Now</th><th>After your click</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** What one project's change says: each detail as it is now and as the click leaves it. */
function detailRows(
  offer: Pick<Offer, "action" | "value" | "before">,
  devices: readonly DeviceView[],
): { label: string; now: string; after: string; same: boolean }[] {
  const previous = offer.before as RepoView & { path?: string };
  const changes: Record<string, unknown> =
    offer.action === "project-settings"
      ? { ...(offer.value.changes as Record<string, unknown>) }
      : { runsOn: offer.value.deviceId };
  if (
    offer.action === "project-settings" &&
    typeof changes.origin === "string" &&
    !previous.origin &&
    !previous.runsOn &&
    previous.kind === "project"
  )
    changes.runsOn = AUTOMATIC_COMPUTER;
  const labels: Record<string, string> = {
    name: "Name",
    scope: "Scope",
    path: "Folder",
    origin: "Where it lives",
    contributionDestination: CONTRIBUTION_WORDS.target,
    delivery: "Where changes go",
    autonomy: "Ask before merging",
    decisionCards: DECISION_CARDS_WORDS.title,
    mergeNotes: m.settingsProjectsMergeNotes(),
    runsIn: m.settingsProjectsRunsIn(),
    rigor: "Rigor",
    costLimit: "Cost limit",
    runsOn: "Runs on",
    placementRequirements: "Computer requirements",
    requireChecks: "Require pull request checks",
    reviewGate: m.settingsProjectsReviewGate(),
    batchGap: BATCH_GAP_WORDS.title,
    batchBranch: m.settingsProjectsBatchBranch(),
    batchBranchRules: m.settingsProjectsBatchBranchRules(),
    contributorDisclosure: m.settingsProjectsDisclosure(),
    workingBranch: m.settingsProjectsWorkingBranch(),
  };
  // Each detail as the project has it now; the project keeps Require pull
  // request checks as its record that it runs none.
  const now = (key: string): unknown =>
    key === "requireChecks"
      ? !previous.noChecks
      : key === "reviewGate"
        ? reviewGateOn(previous)
        : key === "mergeNotes"
          ? previous.mergeNotes !== false
          : key === "contributionDestination"
            ? previous.contribution?.destination
            : previous[key as keyof typeof previous];
  const words = (key: string, value: unknown): string => {
    if (key === "costLimit") {
      const limit = value as CostLimit | null | undefined;
      return !limit ? "Follow the app" : "usd" in limit ? formatUsd(limit.usd) : "No limit";
    }
    if (key === "scope") return value == null || value === "" ? "Not set" : String(value);
    if (key === "delivery") return PROJECT_DELIVERY_WORDS[value as RepoView["delivery"]];
    if (key === "autonomy") return value ? AUTONOMY_WORDS.putsInItself : AUTONOMY_WORDS.asksFirst;
    if (key === "decisionCards") return DECISION_CARDS_WORDS.label(decisionCardsOf(value));
    if (key === "rigor")
      return RIGOR_WORDS[(value ?? "standard") as NonNullable<RepoView["rigor"]>];
    if (key === "origin" && value === null) return "Kept on this computer";
    if (key === "contributionDestination") {
      const route = previous.contribution;
      const target = value === "fork" ? route?.fork : value === "upstream" ? route?.upstream : null;
      if (!target) return m.settingsProjectsContributionNotChosen();
      return `${value === "fork" ? CONTRIBUTION_WORDS.fork : CONTRIBUTION_WORDS.upstream} (${target.fullName})`;
    }
    if (key === "requireChecks" || key === "reviewGate" || key === "mergeNotes")
      return value ? "On" : "Off";
    if (key === "runsIn") return runsInLabel(value as string | null | undefined);
    if (key === "batchGap") return BATCH_GAP_WORDS.label(value as number | null | undefined);
    if (key === "batchBranch")
      return batchBranchName({ batchBranch: (value as string | null | undefined) ?? undefined });
    if (key === "batchBranchRules")
      return value === "use-now"
        ? m.settingsProjectsBatchBranchUseNow()
        : value === "add-first"
          ? m.settingsProjectsBatchBranchAddFirst({
              name: words("batchBranch", changes.batchBranch),
            })
          : m.settingsProjectsBatchBranchNoChange();
    if (key === "contributorDisclosure")
      return value == null
        ? DEFAULT_CONTRIBUTOR_DISCLOSURE
        : value === ""
          ? m.settingsProjectsDisclosureOff()
          : String(value);
    if (key === "workingBranch")
      return value == null || value === "" ? m.settingsProjectsWorkingBranchEmpty() : String(value);
    if (key === "runsOn")
      return value === AUTOMATIC_COMPUTER
        ? AUTOMATIC_WORD
        : value === CLOUD
          ? m.recordRunsOnCloud()
          : value === null
            ? "This computer"
            : devicePlace(devices, String(value)).where;
    if (key === "placementRequirements") {
      const requirements = value as PlacementRequirements | null | undefined;
      const profiles = {
        conversation: "Conversation allowance",
        standard: "Standard allowance",
        heavy: "Heavy allowance",
      };
      return [
        requirements?.systems
          ?.map((system) => (system === "macos" ? "macOS" : "Linux"))
          .join(", ") ?? "This computer's system",
        requirements?.chips?.join(", ") ?? "This computer's architecture",
        requirements?.tools?.length
          ? `Required programs: ${requirements.tools.join(", ")}`
          : "No additional programs",
        profiles[requirements?.profile ?? "standard"],
      ].join(FACT_GAP);
    }
    return String(value);
  };
  return Object.entries(changes).map(([key, value]) => ({
    label: labels[key] ?? key,
    now: words(key, now(key)),
    after: words(key, value),
    // Two computers may share a name, so Runs on compares ids. How a branch
    // name takes effect is the request's, not a value the project keeps. An
    // off nobody recorded is recorded by saving it, and the name in use ends
    // a name's wait, though the words read the same.
    same:
      key === "runsOn"
        ? (previous.runsOn ?? null) === value
        : key === "batchBranchRules" ||
          (words(key, now(key)) === words(key, value) &&
            !(key === "reviewGate" && !previous.reviewGate) &&
            !(key === "batchBranch" && previous.batchNames?.wait)),
  }));
}
