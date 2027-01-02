import type { RepoView } from "@shared/repos";
import type { ProjectEntry } from "./projectGroups";

/**
 * The search over Settings → Projects, one rule for this window and every
 * phone: a list of up to this many lines is read at a glance, so only a
 * longer one offers a field.
 */
export const PROJECT_SEARCH_OVER = 8;

export function projectSearchOffered(entries: readonly ProjectEntry[]): boolean {
  return entries.length > PROJECT_SEARCH_OVER;
}

/** What a repository's line is found by: its name and its project's name and task key. */
export function projectSearchTerms(entry: ProjectEntry, repo: RepoView): string[] {
  return [repo.name, ...(entry.project ? [entry.project.name, entry.project.key] : [])];
}

/** Whether one of the terms holds the typed words, any case. The phone apps match the same way. */
export function holdsSearch(terms: readonly string[], search: string): boolean {
  const words = search.trim().toLowerCase();
  return words === "" || terms.some((term) => term.toLowerCase().includes(words));
}

/** A project of several repositories is found by any of them, and keeps its one line. */
export function entryHoldsSearch(entry: ProjectEntry, search: string): boolean {
  const repos = entry.kind === "several" ? entry.repos : [entry.repo];
  return repos.some((repo) => holdsSearch(projectSearchTerms(entry, repo), search));
}
