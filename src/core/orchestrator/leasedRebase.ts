import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRemoteIdentity } from "../hostEnv";
import { APP_GIT_IDENTITY, git, REMOTE_TIMEOUT_MS } from "../workspace/git";

// i18n-exempt: every answer below is served to the crewmate in the merge answer, never shown to a person
const WORDS = {
  unread: (branch: string, base: string) =>
    `could not read ${branch} and ${base} from the project's own repository`,
  moved: (branch: string) =>
    `${branch} is no longer at the checked version, so nothing was rebased`,
  notBehind: (branch: string, base: string) =>
    `${branch} is not behind ${base}, so nothing was rebased`,
  conflicts: (branch: string, base: string) => `${branch} does not rebase onto ${base} cleanly`,
  noOrigin: (branch: string) =>
    `the project folder's origin is not the project's own repository, so ${branch} was not read from it`,
  unknown: (branch: string) =>
    `the update of ${branch} may have landed; read it again, never send it again`,
} as const;

/** The rebase did not run or did not land, and nothing was written where the project lives. */
export class RebaseRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RebaseRefused";
  }
}

/** The approval's last look withheld the write: its reason is the approval's own, and nothing was written. */
export class RebaseWithheld extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RebaseWithheld";
  }
}

/** The push may have landed: only a read of the branch can tell, and the rebase is never sent again. */
export class RebaseUncertain extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RebaseUncertain";
  }
}

/**
 * What a rebase or its push runs without: the project's hooks, and the
 * options that would write any ref beyond the one task branch (stacked
 * branches the rebase would move, tags a push would follow).
 */
const ISOLATED = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "rebase.updateRefs=false",
  "-c",
  "push.followTags=false",
  // The route was proven for this address: a redirect would reach another one.
  "-c",
  "http.followRedirects=false",
];

/**
 * The redirect ban for the checked routes, for the calls that reach the
 * network only. Git gives a matching `http.<url>.followRedirects` from the
 * person's own configuration priority over the general key, and a `-c` entry
 * for the same address is read last. A route reaching here carries no sign-in
 * (`carriesSignIn`), so naming it in an argument copies no secret.
 */
function redirectBan(routes: readonly string[]): string[] {
  return [...new Set(routes)].flatMap((route) => ["-c", `http.${route}.followRedirects=false`]);
}

/**
 * An address with a user name or password in it. Git would receive it as a
 * command argument, which a process listing and a quoted failure both show,
 * so such a route stays on the crew's repair path; a sign-in held by a
 * credential helper is not in the address and is unaffected.
 */
function carriesSignIn(address: string): boolean {
  try {
    const url = new URL(address);
    return url.username !== "" || url.password !== "";
  } catch {
    return false;
  }
}

/** The leased rebase, as a seam a test stands in for. */
export type LeasedRebase = typeof leasedRebase;

/**
 * Rebase a branch onto its target in a scratch repository and update it where
 * the project lives with a lease on `expectedHead`: the host's own ref check
 * refuses the update when the branch moved, so a push made after the approval
 * is never rewritten. The project's folder is only asked where origin is, as
 * git resolves it for a fetch and for a push. Each must name the approved
 * project's own repository (`holdsRemote`); the app's route can prove that
 * identity without changing the address Git actually uses. The checked
 * addresses are pinned and read back from the scratch repository before the
 * fetch, push or read-back. The work, its refs and its hooks
 * take no part. `beforeWrite` is the approval's last look, run after
 * everything that can fail locally and right before the push; an answer
 * withholds the write with nothing sent. A push that fails and whose branch
 * does not read back as the new version is uncertain, never refused.
 */
export async function leasedRebase(input: {
  repoDir: string;
  branch: string;
  base: string;
  expectedHead: string;
  holdsRemote: (address: string) => boolean;
  /** The approval's last look and the record of the write, given the version about to be pushed. */
  beforeWrite?: (to: string) => string | undefined;
}): Promise<{ headSha: string }> {
  const { repoDir, branch, base, expectedHead } = input;
  const dir = await mkdtemp(join(tmpdir(), "infinitary-rebase-"));
  try {
    const read = (args: string[]) =>
      git(repoDir, ["remote", "get-url", ...args, "origin"]).then(
        (out) => out.trim(),
        () => "",
      );
    const fetchUrl = await read([]);
    const pushUrl = await read(["--push"]);
    if (!fetchUrl || !pushUrl || carriesSignIn(fetchUrl) || carriesSignIn(pushUrl))
      throw new RebaseRefused(WORDS.noOrigin(branch));
    const identify = (address: string) => {
      const identity = gitRemoteIdentity(address);
      return identity && input.holdsRemote(identity.url) ? identity : undefined;
    };
    const fetchIdentity = identify(fetchUrl);
    const pushIdentity = identify(pushUrl);
    if (!fetchIdentity || !pushIdentity) throw new RebaseRefused(WORDS.noOrigin(branch));
    const ref = `refs/heads/${branch}`;
    await git(dir, ["init", "--quiet"]);
    // Git applies address rewrites again in this repository. Pin the checked
    // transport, including the app's endpoint, and refuse any further rewrite.
    await git(dir, ["remote", "add", "pinned", fetchUrl])
      .then(() => git(dir, ["remote", "set-url", "--push", "pinned", pushUrl]))
      .catch(() => {
        throw new RebaseRefused(WORDS.noOrigin(branch));
      });
    // Git sends a push to every effective push address; a fetch from one named
    // remote uses its first address. Exactly one of each must resolve, so an
    // ambiguous configuration is refused rather than guessed at, and it is the
    // checked one.
    const effective = async (args: string[]) => {
      const all = (
        await git(dir, ["remote", "get-url", "--all", ...args, "pinned"]).catch(() => "")
      )
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      return all.length === 1 ? (all[0] as string) : "";
    };
    const fetchRoute = await effective([]);
    const pushRoute = await effective(["--push"]);
    if (fetchRoute !== fetchUrl || pushRoute !== pushUrl)
      throw new RebaseRefused(WORDS.noOrigin(branch));
    const network = [
      ...ISOLATED,
      ...redirectBan([fetchRoute, pushRoute]),
      // The app's endpoint is local, regardless of any proxy set for this remote or URL.
      ...(fetchIdentity.routed || pushIdentity.routed ? ["-c", "remote.pinned.proxy="] : []),
    ];
    // A matching address-specific rule in the person's own configuration can
    // still allow redirects: read the effective value for each checked address
    // and refuse unless it is a ban. The addresses have no user name, so a rule
    // for a user name cannot match them.
    for (const route of new Set([fetchRoute, pushRoute])) {
      // A local path has no redirects to ban.
      if (!/^https?:/i.test(route)) continue;
      const value = await git(dir, [
        ...network,
        "config",
        "--get-urlmatch",
        "http.followRedirects",
        route,
      ]).catch(() => "");
      if (value.trim() !== "false") throw new RebaseRefused(WORDS.noOrigin(branch));
    }
    await git(
      dir,
      [
        ...network,
        "fetch",
        "--quiet",
        "--no-tags",
        "pinned",
        `+${ref}:refs/rebase/head`,
        `+refs/heads/${base}:refs/rebase/base`,
      ],
      { timeoutMs: REMOTE_TIMEOUT_MS },
    ).catch(() => {
      throw new RebaseRefused(WORDS.unread(branch, base));
    });
    if ((await git(dir, ["rev-parse", "refs/rebase/head"])).trim() !== expectedHead)
      throw new RebaseRefused(WORDS.moved(branch));
    const behind = await git(dir, [
      "merge-base",
      "--is-ancestor",
      "refs/rebase/base",
      expectedHead,
    ]).then(
      () => false,
      () => true,
    );
    if (!behind) throw new RebaseRefused(WORDS.notBehind(branch, base));
    await git(dir, [...ISOLATED, "checkout", "--quiet", "--detach", expectedHead]);
    try {
      await git(dir, [...ISOLATED, ...APP_GIT_IDENTITY, "rebase", "--quiet", "refs/rebase/base"]);
    } catch {
      throw new RebaseRefused(WORDS.conflicts(branch, base));
    }
    const headSha = (await git(dir, ["rev-parse", "HEAD"])).trim();
    const withheld = input.beforeWrite?.(headSha);
    if (withheld) throw new RebaseWithheld(withheld);
    try {
      await git(
        dir,
        [
          ...network,
          "push",
          "--quiet",
          "--no-verify",
          "--no-follow-tags",
          `--force-with-lease=${ref}:${expectedHead}`,
          "pinned",
          `${headSha}:${ref}`,
        ],
        { timeoutMs: REMOTE_TIMEOUT_MS },
      );
    } catch {
      // Only a read says whether the update landed; a failed push whose branch
      // is not read back as the new version stays uncertain and is never sent again.
      const there = await git(dir, [...network, "ls-remote", "pinned", ref], {
        timeoutMs: REMOTE_TIMEOUT_MS,
      }).then(
        (out) => out.trim().split(/\s+/)[0] || undefined,
        () => undefined,
      );
      if (there === headSha) return { headSha };
      throw new RebaseUncertain(WORDS.unknown(branch));
    }
    return { headSha };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
