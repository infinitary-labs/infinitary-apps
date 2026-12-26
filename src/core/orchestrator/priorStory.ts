import type { ChangePresentationRecord } from "@shared/changePresentation";
import {
  hostedPresentation,
  type PresentationDestination,
  sameProjectAnyAudience,
} from "@shared/presentationDestination";
import { presentationLines, readPresentationRegion } from "../forge";
import { storyLedgers } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";

/**
 * The published story a closed task left on an already-open pull request,
 * so a follow-up task replaces that region in place and checks title and
 * human edits against it instead of treating the pull request as predating
 * saved stories.
 */
export type PriorPublishedStory = {
  /** The closed task that last published or reconciled this pull request's story. */
  taskId: string;
  /** The pull request number it wrote to. */
  number: number;
  /** The exact story region expected on the pull request now (reconciled or published). */
  region: string;
  /** Every region that closed task wrote, for finding the story after a person's edit. */
  written: readonly string[];
  /** Whether a reconciled prior region was the story alone rather than the whole description. */
  storyAlone?: true;
  /** The title that closed task last left on the pull request, when it owned the title. */
  title?: string;
  /** Whether that closed task's story had already requested the Careful review record. */
  pipelineRecord?: true;
};

export type PriorStoryLookup =
  | { kind: "prior"; prior: PriorPublishedStory }
  | { kind: "active"; owner: string }
  | { kind: "none" };

export type PriorStoryTask = Pick<
  TaskRecord,
  "id" | "key" | "status" | "branch" | "updatedAt" | "closedAt" | "delivery"
>;

export type PriorStoryInput = {
  currentTaskId: string;
  branch: string;
  number: number;
  destination: PresentationDestination;
  body?: string;
  tasks: readonly PriorStoryTask[];
};

/**
 * Finds whether an open pull request without a ledger on `currentTaskId`
 * carries a saved story published by a closed task on the same hosted project.
 * Any other open or active task holding a story ledger for that pull request
 * blocks adoption so two live tasks cannot write competing ledgers to one PR.
 */
export function priorPublishedStory({
  currentTaskId,
  branch,
  number,
  destination,
  body,
  tasks,
}: PriorStoryInput): PriorStoryLookup {
  if (!hostedPresentation(destination)) return { kind: "none" };
  const active: { owner: string; updatedAt: number; id: string }[] = [];
  const candidates: {
    prior: PriorPublishedStory;
    closedAt: number;
    updatedAt: number;
    id: string;
    findable: readonly string[];
  }[] = [];

  for (const task of tasks) {
    if (task.id === currentTaskId) continue;
    const closed = task.status === "done" || task.status === "dropped";
    for (const ledger of storyLedgers(task.delivery)) {
      if (ledger.forkNumber !== undefined) continue;
      if ((ledger.branch ?? task.branch) !== branch) continue;
      const published = ledger.published?.number === number ? ledger.published : undefined;
      const publication = ledger.publication?.number === number ? ledger.publication : undefined;
      const reconciled = ledger.reconciled?.number === number ? ledger.reconciled : undefined;
      const ledgerDestination =
        (published
          ? ledger.revisions.find((saved) => saved.revision === published.revision)?.destination
          : undefined) ??
        (publication
          ? ledger.revisions.find((saved) => saved.revision === publication.revision)?.destination
          : undefined) ??
        ledger.revisions.at(-1)?.destination;
      if (
        !ledgerDestination ||
        !hostedPresentation(ledgerDestination) ||
        !sameProjectAnyAudience(ledgerDestination, destination)
      )
        continue;

      if (!closed) {
        if (published || publication || reconciled) {
          active.push({
            owner: task.key ?? task.id,
            updatedAt: task.updatedAt,
            id: task.id,
          });
        }
        continue;
      }

      if (!published && !reconciled) continue;
      const region = reconciled
        ? reconciled.region
        : (published as NonNullable<typeof published>).region;
      const written = [publication?.region, published?.region].filter(
        (value): value is string => value !== undefined,
      );
      const storyAlone = reconciled?.story === true ? true : undefined;
      const findable = storyAlone ? [...written, region] : written;
      const title =
        published?.title ??
        (published
          ? ledger.revisions.find(
              (saved) => saved.revision === published.revision && saved.version === 2,
            )?.title
          : undefined);
      candidates.push({
        prior: {
          taskId: task.id,
          number,
          region,
          written,
          ...(storyAlone ? { storyAlone } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(ledger.pipelineRecord ? { pipelineRecord: true } : {}),
        },
        closedAt: task.closedAt ?? task.updatedAt,
        updatedAt: task.updatedAt,
        id: task.id,
        findable,
      });
    }
  }

  const [firstActive] = active;
  if (firstActive) {
    active.sort((a, b) => b.updatedAt - a.updatedAt || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
    const chosen = active[0];
    if (chosen) return { kind: "active", owner: chosen.owner };
  }
  if (candidates.length === 0) return { kind: "none" };
  candidates.sort(
    (a, b) =>
      b.closedAt - a.closedAt ||
      b.updatedAt - a.updatedAt ||
      (b.id < a.id ? -1 : b.id > a.id ? 1 : 0),
  );
  if (body !== undefined) {
    const matched = candidates.find(
      (candidate) =>
        readPresentationRegion(body, candidate.prior.taskId, candidate.findable) ===
        presentationLines(candidate.prior.region),
    );
    if (matched) return { kind: "prior", prior: matched.prior };
  }
  const newest = candidates[0];
  return newest ? { kind: "prior", prior: newest.prior } : { kind: "none" };
}

/**
 * Resolves the adopted closed-task story boundary during publication so
 * `ChangePresentations` replaces the prior region in place and checks edits
 * and renames against it.
 */
export function publishPriorContext(
  taskId: string,
  ledger: ChangePresentationRecord,
  openingPrior: PriorPublishedStory | undefined,
  existingNumber: number | undefined,
  replaceRegion: string | undefined,
): {
  prior: PriorPublishedStory | undefined;
  regionTaskId: string;
  previousRegion: string | undefined;
  written: (string | undefined)[];
  priorStoryAlone: boolean;
} {
  const prior =
    !ledger.published && openingPrior && existingNumber === openingPrior.number
      ? openingPrior
      : undefined;
  return {
    prior,
    regionTaskId: prior ? prior.taskId : taskId,
    previousRegion:
      replaceRegion ?? ledger.reconciled?.region ?? ledger.published?.region ?? prior?.region,
    written: [ledger.publication?.region, ledger.published?.region, ...(prior?.written ?? [])],
    priorStoryAlone: ledger.reconciled
      ? ledger.reconciled.story === true
      : prior?.storyAlone === true,
  };
}

/**
 * Resolves the adopted closed-task story boundary while reconciling an
 * uncertain write against the host's current description.
 */
export function reconcilePriorContext(
  taskId: string,
  ledger: ChangePresentationRecord,
  publicationRegion: string,
  prior: PriorPublishedStory | undefined,
  foundNumber: number | undefined,
): {
  priorHere: PriorPublishedStory | undefined;
  regionTaskId: string;
  written: (string | undefined)[];
} {
  const priorHere = prior && foundNumber === prior.number ? prior : undefined;
  return {
    priorHere,
    regionTaskId: priorHere ? priorHere.taskId : taskId,
    written: [
      publicationRegion,
      ledger.published?.region,
      ...(priorHere?.written ?? []),
      ...(ledger.reconciled
        ? ledger.reconciled.story
          ? [ledger.reconciled.region]
          : []
        : priorHere?.storyAlone
          ? [priorHere.region]
          : []),
    ],
  };
}
