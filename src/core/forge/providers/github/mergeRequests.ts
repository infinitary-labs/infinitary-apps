import type { MergeWay, MergeWays } from "@shared/batches";
import { type ForgeChange, ForgeError } from "../../forge";

export function mergeBody(change: ForgeChange, headSha: string, way: MergeWay) {
  return {
    // GitHub refuses the merge if its head changed after the checks read.
    sha: headSha,
    merge_method: way,
    // A rebase merge writes no commit of its own: each change keeps its own.
    ...(way === "rebase"
      ? {}
      : {
          commit_title: change.squashSubject ?? change.title ?? "",
          commit_message: change.squashMessage ?? change.body ?? "",
        }),
  };
}

export function mergeSettingsOf(repo: unknown, place: string): { branch: string; ways: MergeWays } {
  const read = repo as {
    default_branch?: string;
    allow_squash_merge?: boolean;
    allow_merge_commit?: boolean;
    allow_rebase_merge?: boolean;
  } | null;
  if (
    !read?.default_branch ||
    typeof read.default_branch !== "string" ||
    typeof read.allow_squash_merge !== "boolean" ||
    typeof read.allow_merge_commit !== "boolean" ||
    typeof read.allow_rebase_merge !== "boolean"
  )
    throw new ForgeError(
      "permission",
      `${place} did not say which merges this project allows for this sign-in.`,
    );
  return {
    branch: read.default_branch,
    ways: {
      squash: read.allow_squash_merge,
      merge: read.allow_merge_commit,
      rebase: read.allow_rebase_merge,
    },
  };
}
