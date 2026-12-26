import type {
  ProjectFileSettingKey,
  ProjectFileSettings,
  ProjectSettingChange,
} from "@shared/projectFiles";
import type { RepoView } from "@shared/repos";
import { contractChange, listsChange } from "./contractChanges";

/**
 * A working branch from a repository's own settings file
 * (`project-file-working-branch.md`). A side from before the change reads a
 * file's settings and a change's setting keys as closed sets, so one
 * `workingBranch` would leave every answer carrying a repository, or a
 * task's revision, unreadable there.
 */
export const PROJECT_FILE_WORKING_BRANCH = contractChange("project-file-working-branch");

/** A merge way from a repository's own settings file (`project-file-merge-way.md`), closed sets as above. */
export const PROJECT_FILE_MERGE_WAY = contractChange("project-file-merge-way");

/** The file-set keys a side listing `changes` cannot read. */
function unreadKeys(changes: readonly string[] | null | undefined): ProjectFileSettingKey[] {
  return [
    ...(listsChange(changes, PROJECT_FILE_WORKING_BRANCH) ? [] : ["workingBranch" as const]),
    ...(listsChange(changes, PROJECT_FILE_MERGE_WAY) ? [] : ["mergeWay" as const]),
  ];
}

/** The answers that carry whole repositories, each as its channel answers it. */
const REPO_ANSWERS: Record<
  string,
  (value: unknown, each: (repo: RepoView) => RepoView) => unknown
> = {
  "inf:repos:list": (value, each) => (Array.isArray(value) ? value.map(each) : value),
  "inf:repos:configure": (value, each) => each(value as RepoView),
  "inf:repos:apply-file-settings": (value, each) => each(value as RepoView),
  "inf:devices:runs-on": (value, each) => each(value as RepoView),
  "inf:repos:setup": (value, each) => {
    const result = value as { repo?: RepoView };
    return result?.repo ? { ...result, repo: each(result.repo) } : value;
  },
};

function without(
  settings: ProjectFileSettings,
  keys: readonly ProjectFileSettingKey[],
): ProjectFileSettings {
  const kept = { ...settings };
  for (const key of keys) delete kept[key];
  return kept;
}

/**
 * A repository as a view from before a setting reads it: the value in effect
 * stays, which that view shows in its own field, if it has one, and whose edit
 * the home refuses, naming the file. A waiting change that moves the setting
 * is left out, since Apply there would take a value that view never showed; a
 * newer view still applies it.
 */
function olderRepo(repo: RepoView, keys: readonly ProjectFileSettingKey[]): RepoView {
  const file = repo?.fileSettings;
  if (!file) return repo;
  const { pending, ...rest } = file;
  const keepPending = pending && keys.every((key) => pending.settings[key] === file.settings[key]);
  return {
    ...repo,
    fileSettings: {
      ...rest,
      settings: without(file.settings, keys),
      ...(keepPending
        ? { pending: { ...pending, settings: without(pending.settings, keys) } }
        : {}),
    },
  };
}

/** An answer as `changes`' view reads it. */
export function reposFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  const shape = REPO_ANSWERS[channel];
  const unread = unreadKeys(changes);
  if (!shape || value == null || unread.length === 0) return value;
  return shape(value, (repo) => olderRepo(repo, unread));
}

/**
 * A task's revision as `homeChanges`' home reads it: a home from before a
 * setting reads a setting's key as a closed set, so that setting's line is
 * left out and the card names the others.
 */
export function revisionFor<T>(answer: T, homeChanges: readonly string[] | null | undefined): T {
  const lines = (answer as { changeLines?: { projectSettings?: ProjectSettingChange[] } })
    ?.changeLines;
  const unread = unreadKeys(homeChanges);
  if (!lines?.projectSettings || unread.length === 0) return answer;
  const projectSettings = lines.projectSettings.filter((one) => !unread.includes(one.key));
  const { projectSettings: _all, ...rest } = lines;
  return {
    ...answer,
    changeLines: { ...rest, ...(projectSettings.length ? { projectSettings } : {}) },
  } as T;
}
