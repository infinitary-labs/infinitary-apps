/**
 * Azure Repos addresses (`docs/forge.md`, "Azure DevOps sign-in and
 * projects"). One organization is reached under two names, `dev.azure.com/<org>`
 * and `<org>.visualstudio.com`, and the app keeps one sign-in for both, named
 * by the second: it is a host name, which a sign-in is keyed by.
 *
 * Pure: nothing here reads git, the network or a sign-in.
 */

/** The host the app keys an organization's sign-in by. */
export function azureOrganizationHost(organization: string): string {
  return `${organization.toLowerCase()}.visualstudio.com`;
}

/** The organization a sign-in host names, or undefined for a host that is not one. */
export function azureOrganizationOf(host: string): string | undefined {
  return /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.visualstudio\.com$/.exec(host.toLowerCase())?.[1];
}

/** An organization as the person types and reads it: `dev.azure.com/contoso`, never the sign-in's own `contoso.visualstudio.com`. */
export function azurePlace(host: string): string {
  const organization = azureOrganizationOf(host);
  return organization ? `dev.azure.com/${organization}` : host;
}

/** Whether a host name is one Azure DevOps answers on, whichever organization. */
export function isAzureHost(host: string): boolean {
  const name = host.toLowerCase();
  return (
    name === "dev.azure.com" ||
    name === "ssh.dev.azure.com" ||
    azureOrganizationOf(name) !== undefined ||
    /^vs-ssh\.visualstudio\.com$/.test(name)
  );
}

export type AzureAddress = {
  /** The organization's sign-in host, or null where the address names no organization. */
  host: string | null;
  /** The repository's project and name, where the address names a repository. */
  project?: string;
  name?: string;
};

/**
 * What an Azure Repos address names. `segments` are the path's parts,
 * decoded. A host that is not Azure's returns undefined.
 *
 * Spellings: `https://dev.azure.com/<org>/<project>/_git/<repo>`, the same
 * with `<org>@` before the host, `https://<org>.visualstudio.com/[DefaultCollection/]<project>/_git/<repo>`,
 * a repository named as its project (`.../_git/<repo>` with no project), and SSH's
 * `ssh.dev.azure.com:v3/<org>/<project>/<repo>`.
 */
export function azureAddressOf(
  host: string,
  segments: readonly string[],
  ssh: boolean,
): AzureAddress | undefined {
  const name = host.toLowerCase();
  if (!isAzureHost(name)) return undefined;
  const parts = segments.map((part) => part.replace(/\.git$/, "")).filter(Boolean);
  if (ssh) {
    // `vs-ssh.visualstudio.com:v3/<org>/<project>/<repo>` and `ssh.dev.azure.com:v3/...` alike.
    const [version, organization, project, repository] = parts;
    if (version !== "v3" || !organization) return { host: null };
    return repository && project
      ? { host: azureOrganizationHost(organization), project, name: repository }
      : { host: azureOrganizationHost(organization) };
  }
  let rest = parts;
  let organization = azureOrganizationOf(name);
  if (name === "dev.azure.com") {
    organization = rest[0];
    rest = rest.slice(1);
  }
  if (!organization) return { host: null };
  // `DefaultCollection` is the collection every organization has had since Team Foundation Server.
  if (rest[0]?.toLowerCase() === "defaultcollection") rest = rest.slice(1);
  const git = rest.indexOf("_git");
  const sign = azureOrganizationHost(organization);
  if (git < 0 || !rest[git + 1]) return { host: sign };
  return {
    host: sign,
    project: git === 0 ? rest[git + 1] : (rest[0] as string),
    name: rest[git + 1] as string,
  };
}

/**
 * The address prefixes git may be given for an organization's HTTPS
 * remotes, which the app maps onto its own endpoint: each with or
 * without the organization before `@`.
 */
export function azureRouteSpellings(host: string): string[] {
  const organization = azureOrganizationOf(host);
  if (!organization) return [`https://${host}/`];
  return [
    `https://${host}/`,
    `https://${organization}@${host}/`,
    `https://dev.azure.com/${organization}/`,
    `https://${organization}@dev.azure.com/${organization}/`,
  ];
}

/**
 * The prefix of an Azure Repos HTTPS origin up to its organization, exactly as
 * written, with the sign-in host it belongs to. git's `insteadOf` matches
 * letters as they are, so an origin written `dev.azure.com/Contoso/` is routed
 * by that spelling as well as by the lowercase ones `azureRouteSpellings` gives.
 * Userinfo stays only when it is the organization's own name, as Azure's clone
 * dialog writes it: any other, a token included, is never written into a
 * setting every child process carries, so such an origin names no prefix.
 */
export function azureOriginPrefix(origin: string): { host: string; prefix: string } | undefined {
  const found =
    /^(https:\/\/(?:[^@/\s]+@)?)(dev\.azure\.com\/([^/\s]+)\/|([^/@\s]+)\.visualstudio\.com\/)/i.exec(
      origin,
    );
  if (!found) return undefined;
  const organization = found[3] ?? found[4];
  if (!organization) return undefined;
  const user = /^https:\/\/([^@/\s]+)@/i.exec(found[1] ?? "")?.[1];
  if (user !== undefined && user.toLowerCase() !== organization.toLowerCase()) return undefined;
  return {
    host: `${organization.toLowerCase()}.visualstudio.com`,
    prefix: `${found[1]}${found[2]}`,
  };
}
