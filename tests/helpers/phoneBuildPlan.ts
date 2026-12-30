import { randomBytes } from "node:crypto";
import type { Core } from "@core/index";
import { seedTask } from "@core/tasks/seedTask";
import type { PressedBuildSettings } from "@shared/buildSettings";
import type { Scenario } from "../e2e/mockProvider";
import { buildMenu } from "../e2e/scenarios/buildMenu";
import {
  PLAN_CRITIQUE_CARD_TITLE,
  PLAN_CRITIQUE_MARKER,
  PLAN_CRITIQUE_PARTS,
  planCritique,
} from "../e2e/scenarios/planCritique";
import { clearPhoneCards } from "./phoneCrewCards";
import { reviewMenu } from "./phoneSwipeFixture";

/**
 * The build menu steps' fixture of the `cards-swipe` phone journey part
 * (docs/task-graph.md, "Settings picked at approval"): a planning task whose
 * scripted planner puts up a ready plan card of two parts, so the host itself
 * marks its approval and keeps its chain, and the first mate's scripted turn on
 * the approval, which files the builds with start_plan. Real: the card, the
 * press, its draft, start_plan and the filed records. The builds that can start
 * are held open on the stand-in model, and the next plan put up drops them.
 */
const PLANNER = "phone-build-plan-";
const PROMPT = `${PLAN_CRITIQUE_MARKER} read the meter on its first paint`;

/** The desktop journeys' planner, for this fixture's own task alone. */
const planner: Scenario = () => {
  const answer = planCritique();
  return (request) =>
    !request.isFirstmate && request.latestUserTail.includes(PROMPT) ? answer(request) : undefined;
};

/** The desktop journey's filing turn, for this fixture's own plans alone: the home's other plan cards file nothing. */
const filer: Scenario = () => {
  const answer = buildMenu();
  return (request) =>
    request.hasToolResults || request.latestUserTail.includes(PLANNER)
      ? answer(request)
      : undefined;
};

/** Each build's crewmate stays at work: how a build runs is another test's. */
const builds: Scenario = () => (request) =>
  !request.isFirstmate &&
  request.wantsStream &&
  PLAN_CRITIQUE_PARTS.some((part) => request.latestUserTail.includes(part.goal))
    ? { held: true }
    : undefined;

export const phoneBuildPlanScenarios: Scenario[] = [planner, filer, builds];

/** What the part reads: the card's kept picks, the button pressed, and the settings and builds the press filed. */
type BuildPlanState = {
  draft: unknown;
  chosen: string | null;
  settings: PressedBuildSettings | null;
  builds: {
    title: string;
    priority: number;
    model: string | null;
    merging: boolean | null;
    startAt: number | null;
  }[];
};

export function phoneBuildPlanControls(
  core: Core,
  until: (predicate: () => boolean) => Promise<void>,
) {
  let plan: { id: string; card: string } | undefined;
  const { tasks, supervisor, cardDrafts } = core.services;
  const filed = () => plan && tasks.get(plan.id)?.delivery?.requiredActionOffer?.chain?.filed;

  async function raise() {
    for (const id of Object.values(filed()?.tasks ?? {}))
      tasks.close(id, { status: "dropped", reason: "cancelled", actor: "host" });
    await clearPhoneCards(core);
    const menu = await reviewMenu(core);
    const task = seedTask(tasks, {
      id: `${PLANNER}${randomBytes(4).toString("hex")}`,
      title: "Plan the meter's first paint",
      status: "queued",
      startPolicy: "on-request",
      prompt: PROMPT,
      intent: { goal: PROMPT, userWords: PROMPT, constraints: [{ kind: "read-only" }] },
      shape: { kind: "plan", kind_source: "classifier:test", deliverable: "answer" },
    });
    await supervisor.starts.startQueuedNow(task.id, { audience: "captain" });
    const card = () =>
      supervisor.cards
        .snapshot()
        .find((open) => open.taskId === task.id && open.actions.some((action) => action.builds));
    await until(() => card() !== undefined);
    plan = { id: task.id, card: card()?.id ?? "" };
    supervisor.cards.flushBroadcast();
    return {
      title: PLAN_CRITIQUE_CARD_TITLE,
      model: menu.model,
      modelKey: menu.modelKey,
      builds: PLAN_CRITIQUE_PARTS.map((part) => part.title),
    };
  }

  async function state(): Promise<BuildPlanState> {
    if (!plan) throw new Error("Put the plan up first");
    const { card } = plan;
    const record = filed();
    return {
      draft: cardDrafts.read().find((draft) => draft.cardId === card)?.buildSettings ?? null,
      chosen: (await core.dispatch("inf:cards:past", [card]))?.ending.actionId ?? null,
      settings: record?.settings ?? null,
      builds: Object.values(record?.tasks ?? {}).flatMap((id) => {
        const build = tasks.get(id);
        return build
          ? [
              {
                title: build.title,
                priority: build.priority,
                model: build.shape?.override_model_id ?? null,
                merging: build.shape?.autonomy_ask ?? null,
                startAt: build.gate?.until ?? null,
              },
            ]
          : [];
      }),
    };
  }

  return {
    /** Answers `POST swipe-build-plan`, which puts a new plan up alone, and `GET swipe-build-state`. */
    async command(command: string): Promise<unknown> {
      if (command === "POST swipe-build-plan") return raise();
      if (command === "GET swipe-build-state") return state();
      return undefined;
    },
  };
}
