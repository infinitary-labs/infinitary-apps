import { projectGroup, projectTogether } from "@core/knowledge/homeKnowledge";
import { KnowledgeService } from "@core/knowledge/knowledgeService";
import type { AppDatabase } from "@core/storage/db";
import { ProjectStore } from "@core/storage/projectStore";
import { RepoRegistry } from "@core/workspace/repoRegistry";

/**
 * Knowledge over the app's own project rows in `db`, read through the same
 * project reads the home hands it, so a direction can name a whole project.
 */
export function projectKnowledge(db: AppDatabase, root: string, changed?: () => void) {
  const store = new ProjectStore(db);
  const repos = new RepoRegistry(db, root);
  const knowledge = new KnowledgeService({
    projects: {
      get: (id) => repos.nameAndPath(id),
      list: () => repos.namesAndPaths(),
      together: projectTogether(store),
      group: projectGroup(store),
    },
    ...(changed ? { changed } : {}),
  });
  return { knowledge, store, repos };
}
