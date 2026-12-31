import type { ForgeProject } from "@shared/forges";
import { ForgeError } from "../../forge";
import { GiteaClient, type GiteaOptions } from "./client";

export type GiteaRepository = {
  full_name?: unknown;
  clone_url?: unknown;
  html_url?: unknown;
  updated_at?: unknown;
  private?: unknown;
};

const MAX_REPOSITORY_PAGES = 10;

/** Gitea project listing and exact `owner/name` lookup (`docs/forge.md`, "Gitea"). */
export class GiteaProjects {
  readonly nestedNamespace = false;
  private readonly client: GiteaClient;
  constructor(
    private readonly host: string,
    options: GiteaOptions,
  ) {
    this.client = new GiteaClient(host, options);
  }

  async listProjects(): Promise<ForgeProject[]> {
    return (await this.listProjectsPaged()).projects;
  }

  async listProjectsPaged(): Promise<{ projects: ForgeProject[]; complete: boolean }> {
    const path = "/user/repos?sort=updated&order=desc";
    const listed = await this.client.list(path, MAX_REPOSITORY_PAGES, 50, this.checked);
    return { projects: listed.values, complete: listed.complete };
  }

  async findProject(fullName: string): Promise<ForgeProject | null> {
    const [owner, name, ...rest] = fullName.split("/");
    if (!owner || !name || rest.length > 0) return null;
    try {
      const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
      return await this.client.getView(path, this.checked);
    } catch (caught) {
      if (caught instanceof ForgeError && caught.failure === "not-found") return null;
      throw caught;
    }
  }

  private checked = (row: unknown) => {
    if (typeof row !== "object" || row === null || Array.isArray(row))
      throw new ForgeError("transient", "Gitea's project could not be read.");
    const r = row as GiteaRepository;
    const fullName = r.full_name;
    if (typeof fullName !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(fullName))
      throw new ForgeError("transient", "Gitea's project could not be read.");
    const view: ForgeProject = {
      fullName,
      // Keep server-supplied links only when they stay on this signed-in host over HTTPS.
      cloneUrl: this.onThisHost(r.clone_url) ?? `https://${this.host}/${fullName}.git`,
      url: this.onThisHost(r.html_url) ?? `https://${this.host}/${fullName}`,
      updatedAt: typeof r.updated_at === "string" ? r.updated_at : null,
      private: r.private === true,
    };
    return { view, shown: [view.fullName, view.cloneUrl, view.url ?? "", view.updatedAt ?? ""] };
  };

  private onThisHost(address: unknown): string | null {
    if (typeof address !== "string") return null;
    try {
      const url = new URL(address);
      if (url.protocol !== "https:" || url.host.toLowerCase() !== this.host) return null;
      url.username = "";
      url.password = "";
      return url.toString();
    } catch {
      return null;
    }
  }
}
