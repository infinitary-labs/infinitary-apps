import { git } from "../workspace/git";

/**
 * GitHub's rule that a push creating or updating a workflow file needs the
 * `workflow` scope (docs/forge.md, "The app's own sign-in"): an OAuth sign-in
 * whose app authorization was approved without it answers as valid for
 * everything else yet is refused at that push, where git says only that the
 * ref was rejected. The app holds the typed facts on both sides: the scopes
 * GitHub itself named for the stored sign-in, and the workflow files the
 * version to be pushed creates. Where both say the push will be refused, the
 * delivery path says so by name and carries the change only a person logged
 * into GitHub can make - add the scope to the app's authorization there, or
 * revoke it and sign in again with nothing kept (a plain re-login adds
 * nothing: GitHub keeps an existing authorization at the scopes granted when
 * it was first approved) - with the app-side entry of that route as a typed
 * way the captain's card can carry as it stands.
 */

/** GitHub's own name for the scope that lets a sign-in write workflow files. */
export const WORKFLOW_SCOPE = "workflow";

/** A workflow file GitHub's rule covers: under `.github/workflows/`, YAML. */
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;

/** The workflow files a `git diff --name-only` listing creates or updates. */
export function workflowFilesOfDiff(diffNameOnly: string): string[] {
  return diffNameOnly
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => WORKFLOW_FILE.test(path));
}

/**
 * Whether GitHub itself named the sign-in's scopes and did not name the
 * workflow scope among them; undefined - the host named nothing, or GitHub
 * CLI holds the sign-in - is never read as a missing scope.
 */
export function namedWithoutWorkflowScope(scopes: readonly string[] | undefined): boolean {
  return scopes !== undefined && scopes.length > 0 && !scopes.includes(WORKFLOW_SCOPE);
}

/** The first diff that reads, in the first folder that holds both versions. */
async function touchedWorkflowFiles(
  dirs: readonly (string | undefined)[],
  ranges: readonly string[],
  head: string,
): Promise<string[] | undefined> {
  for (const dir of dirs) {
    if (!dir) continue;
    for (const from of ranges) {
      // --diff-filter=d: GitHub's rule covers creating or updating a workflow
      // file; a deleted one needs no workflow scope, so deletions say nothing.
      const diff = await git(dir, [
        "diff",
        "--name-only",
        "--diff-filter=d",
        `${from}...${head}`,
      ]).catch(() => undefined);
      if (diff === undefined) continue;
      // The diff read: its answer is the answer, and other ranges say no more.
      return workflowFilesOfDiff(diff);
    }
  }
  return undefined;
}

/**
 * The refusal words, with the typed way rendered as the structured refusals
 * render theirs (`renderSignInRefusal`): the sentence, then the ways in a
 * fenced JSON block. The words carry what only a person logged into the
 * host can do, because the host keeps an existing app authorization at the
 * scopes granted when it was first approved - a plain re-login adds nothing
 * (BUA-41's finding). The way is the app-side entry of the one route the
 * app can reach: after the entry is revoked, the sign-in again starts here.
 */
export function workflowScopeRefusalWords(input: {
  /** The person's word for the host: "GitHub", or its own address. */
  name: string;
  host: string;
  /** The scopes GitHub named for the stored sign-in, none of them workflow. */
  granted: readonly string[];
  /** The workflow files this version creates or updates. */
  files: readonly string[];
}): string {
  const { name, host, granted, files } = input;
  const shown = files.slice(0, 5).join(", ");
  // i18n-exempt: a fragment of the refusal this function serves to the crewmate's model, English like the rest of it
  const listed = files.length > 5 ? `${shown}, and ${files.length - 5} more` : shown;
  const ways = [
    {
      // i18n-exempt: the way's label as the refusal renders it, the shape signInRefusal.ts gives its own ways
      label: `After revoking on ${name}, sign in again`,
      effect: { kind: "open" as const, target: "projects" as const, signIn: host },
    },
  ];
  const structured = { refused: "sign-in-scope", host, scope: WORKFLOW_SCOPE, ways };
  // i18n-exempt: a tool refusal served to the crewmate's model, never shown
  return (
    `${name} will refuse this push as it stands: the version creates or updates ` +
    `workflow files (${listed}), and ${name} lets no sign-in write one without the ` +
    `workflow scope, which the sign-in kept here was never granted - it holds ` +
    `${granted.join(", ")}. Report this as a blocker on a card saying what only a ` +
    `person logged into ${name} can change: ${name} keeps an existing app ` +
    `authorization at the scopes granted when it was first approved, so signing ` +
    `in again adds nothing. The card carries the way out below as it stands, and ` +
    `says the workflow scope must first be added to this app's entry on ${name}'s ` +
    `authorized-application settings, or that entry revoked and this app signed in ` +
    `again below, where ${name} then asks for its scopes afresh, the workflow ` +
    `scope among them.\n\`\`\`json\n${JSON.stringify(structured, null, 2)}\n\`\`\``
  );
}

/**
 * The words naming a push GitHub will refuse for the missing workflow scope,
 * or undefined when the typed facts do not say so: not a GitHub host, the
 * sign-in holds the scope or named none, or no readable version of the
 * change touches a workflow file. `pushed`, where given, is the version the
 * host already holds; the new delta against it is what GitHub checks.
 */
export async function workflowScopeRefusal(input: {
  kind: string;
  host: string | null;
  place: string | null;
  head: string;
  /** The story's starting commit: what the change adds to the project. */
  base: string | undefined;
  /** The version the host already holds, where it holds one. */
  pushed: string | undefined;
  /** Folders that may hold the versions, most local first. */
  dirs: readonly (string | undefined)[];
  signInScopes: ((host: string) => string[] | undefined) | undefined;
}): Promise<string | undefined> {
  const { kind, host, place, head, base, pushed, dirs, signInScopes } = input;
  if (kind !== "github" || !host || !signInScopes) return undefined;
  const granted = signInScopes(host);
  if (!namedWithoutWorkflowScope(granted)) return undefined;
  const ranges = [pushed, base].filter((from): from is string => typeof from === "string");
  if (ranges.length === 0) return undefined;
  const files = await touchedWorkflowFiles(dirs, ranges, head);
  if (files === undefined || files.length === 0) return undefined;
  return workflowScopeRefusalWords({
    name: place ?? host,
    host,
    granted: granted ?? [],
    files,
  });
}
