import { forgeOf, hasChangeRequests } from "@shared/forge";
import type { MergeReview } from "@shared/mergeReview";
import type { RepoView } from "@shared/repos";
import type { Forge, ForgeChange } from "../forge";
import type { TaskRecord } from "../storage/taskRecords";
import { type ChangeContext, reviewOf } from "./changeContext";

type OpenedReviewInput = {
  record: TaskRecord;
  forge: Forge;
  change: ForgeChange;
  asked?: string;
  repo?: RepoView;
  elsewhere?: RepoView;
};

export async function openedChangeReview(
  context: Pick<ChangeContext, "now" | "workBranch">,
  input: OpenedReviewInput,
): Promise<MergeReview | undefined> {
  const { record, forge, change, asked, repo, elsewhere } = input;
  const { host, owner, name } = forgeOf(repo?.origin);
  if (change.number === undefined || !hasChangeRequests(forge.kind) || !host || !owner || !name)
    return undefined;
  const base = change.base ?? asked ?? (await context.workBranch(repo, forge, record));
  return reviewOf(
    forge,
    { host, owner, name },
    { ...change, number: change.number, base },
    context.now(),
    { opened: true, ...(elsewhere ? { repoId: elsewhere.id } : {}) },
  );
}
