import { createHash, randomBytes } from "node:crypto";

/** Every install's branch sits under this prefix in the backup repository. */
export const INSTALLS_PREFIX = "refs/heads/installs/";

/** The kind of app an install is: the released app or a development build. */
export type InstallKind = "live" | "dev";

/** A computer's name as one safe branch segment. */
export function nameSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  return slug || "computer";
}

/**
 * One computer's segment: its name for a person reading the branch list, and
 * four hex of a hash that finds it again when the computer is renamed. The
 * repository id salts the hash, so the same computer is not recognisable
 * across two repositories.
 */
export function machineSegment(input: {
  computerName: string;
  hardwareId: string;
  repositoryId: string;
}): string {
  return `${nameSlug(input.computerName)}-${machineTag(input.hardwareId, input.repositoryId)}`;
}

/** The four hex that find a computer in a repository's branch list. */
export function machineTag(hardwareId: string, repositoryId: string): string {
  return createHash("sha256").update(`${hardwareId}\n${repositoryId}`).digest("hex").slice(0, 4);
}

/** A new install's id: its kind and four hex that tell two installs on one computer apart. */
export function newInstallId(kind: InstallKind): string {
  return `${kind}-${randomBytes(2).toString("hex")}`;
}

export function installBranch(machine: string, install: string): string {
  return `${INSTALLS_PREFIX}${machine}/${install}`;
}
