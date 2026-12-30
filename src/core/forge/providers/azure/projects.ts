import type { ForgeProject } from "@shared/forges";
import { ForgeError } from "../../forge";
import { AnswerTooLarge, AzureClient, type AzureOptions } from "./client";

type Named = { name?: unknown };
type Repository = {
  name?: unknown;
  isDisabled?: unknown;
  webUrl?: unknown;
  project?: { name?: unknown; visibility?: unknown; lastUpdateTime?: unknown };
};

/** Calls the project-by-project fallback makes: the organization's projects, a hundred at a time, then each project's repositories. */
const MAX_CALLS = 30;
const PROJECTS_PER_PAGE = 100;

/**
 * The repositories of an organization's projects the token can read, as
 * `project/repository`, and an exact lookup of one (`docs/forge.md`,
 * "Azure DevOps sign-in and projects"). Azure DevOps lists repositories
 * across the organization in one call; an answer past the byte cap falls back to one
 * project at a time, which stops at a call budget and says it is not complete.
 */
export class AzureProjects {
  readonly nestedNamespace = false;
  private readonly client: AzureClient;
  constructor(
    host: string,
    private readonly organization: string,
    options: AzureOptions,
  ) {
    this.client = new AzureClient(host, options);
  }

  async listProjects(): Promise<ForgeProject[]> {
    return (await this.listProjectsPaged()).projects;
  }

  async listProjectsPaged(): Promise<{ projects: ForgeProject[]; complete: boolean }> {
    // One call lists every project's repositories; an organization whose answer is past the byte cap is read project by project.
    try {
      const all = await this.client.get<{ value?: Repository[] } | null>("/_apis/git/repositories");
      if (!all || !Array.isArray(all.value))
        throw new ForgeError("transient", "Azure DevOps's repository list could not be read.");
      const projects: ForgeProject[] = [];
      for (const repository of all.value) {
        const project = repository.project?.name;
        const view = typeof project === "string" ? this.projectView(repository, project) : null;
        if (view) projects.push(view);
      }
      return { projects, complete: true };
    } catch (caught) {
      if (!(caught instanceof AnswerTooLarge)) throw caught;
    }
    return this.listByProject();
  }

  private async listByProject(): Promise<{ projects: ForgeProject[]; complete: boolean }> {
    let calls = 0;
    const projectNames: string[] = [];
    let more = true;
    while (more && calls < MAX_CALLS) {
      calls++;
      const page = await this.client.get<{ value?: Named[] } | null>(
        `/_apis/projects?$top=${PROJECTS_PER_PAGE}&$skip=${projectNames.length}`,
      );
      if (!page || !Array.isArray(page.value))
        throw new ForgeError("transient", "Azure DevOps's project list could not be read.");
      for (const entry of page.value)
        if (typeof entry.name === "string") projectNames.push(entry.name);
      more = page.value.length === PROJECTS_PER_PAGE;
    }
    const projects: ForgeProject[] = [];
    let read = 0;
    let tooLarge = false;
    for (const name of projectNames) {
      if (calls >= MAX_CALLS) break;
      calls++;
      read++;
      let page: { value?: Repository[] } | null;
      try {
        page = await this.client.get<{ value?: Repository[] } | null>(
          `/${encodeURIComponent(name)}/_apis/git/repositories`,
        );
      } catch (caught) {
        // One project with more repositories than the app reads at once leaves that project out, never the organization.
        if (!(caught instanceof AnswerTooLarge)) throw caught;
        tooLarge = true;
        continue;
      }
      if (!page || !Array.isArray(page.value))
        throw new ForgeError("transient", "Azure DevOps's repository list could not be read.");
      for (const repository of page.value) {
        const view = this.projectView(repository, name);
        if (view) projects.push(view);
      }
    }
    return { projects, complete: !more && !tooLarge && read === projectNames.length };
  }

  async findProject(fullName: string): Promise<ForgeProject | null> {
    const [project, name, ...rest] = fullName.split("/");
    if (!project || !name || rest.length > 0) return null;
    try {
      return this.projectView(
        await this.client.get<Repository>(
          `/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(name)}`,
        ),
        project,
      );
    } catch (caught) {
      if (caught instanceof ForgeError && caught.failure === "not-found") return null;
      throw caught;
    }
  }

  private projectView(repository: Repository, project: string): ForgeProject | null {
    if (typeof repository.name !== "string" || repository.isDisabled === true) return null;
    const where = `${encodeURIComponent(project)}/_git/${encodeURIComponent(repository.name)}`;
    const base = `https://dev.azure.com/${encodeURIComponent(this.organization)}`;
    return {
      fullName: `${project}/${repository.name}`,
      // The app's git sign-in names its own user, so the address carries none.
      cloneUrl: `${base}/${where}`,
      url: `${base}/${where}`,
      updatedAt: null,
      private: repository.project?.visibility !== "public",
    };
  }
}
