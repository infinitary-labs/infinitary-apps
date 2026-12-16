import { join } from "node:path";
import type { FmEvent } from "@shared/events";
import { forgeOf, GITHUB_COM, kindOfHost } from "@shared/forge";
import { type ChangeRequestKind, changeRequestHostAt, changeRequestKind } from "@shared/forgeKinds";
import {
  type ForgeChangeRow,
  type ForgeChangesView,
  type ForgeProject,
  type ForgeProjectListing,
  forgeSignInCardId,
} from "@shared/forges";
import type { HostCapabilities } from "../host";
import { configureGitSignIn } from "../hostEnv";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { FirstmateAgentOptions } from "../orchestrator/firstmateAgent";
import type { AppPaths } from "../paths";
import type { TrackingStore } from "../releaseTracking";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import type { Forge, ForgeLocation } from "./forge";
import { githubCliFor } from "./githubCli";
import { forgeHealthNoteLine } from "./healthNote";
import {
  conditionalGets,
  createForgeResolver,
  type ForgeBindings,
  forgeSignInProviders,
  forgeSignInServers,
  isSignInForgeFailure,
  remoteProjectsText,
} from "./index";
import { BitbucketForge } from "./providers/bitbucket/bitbucketForge";
import { readBitbucketOpenChanges } from "./providers/bitbucket/changes";
import { bitbucketApiBaseFor } from "./providers/bitbucket/client";
import { readDataCenterOpenChanges } from "./providers/bitbucket/dataCenterChanges";
import { bitbucketDataCenterBaseFor } from "./providers/bitbucket/dataCenterClient";
import { DataCenterForge } from "./providers/bitbucket/dataCenterForge";
import { readOpenChanges } from "./providers/github/changes";
import { GitHubForge, githubApiBaseFor } from "./providers/github/githubForge";
import { readGitLabOpenChanges } from "./providers/gitlab/changes";
import { gitlabApiBaseFor } from "./providers/gitlab/client";
import { GitLabForge } from "./providers/gitlab/gitlabForge";
import { chooseRepoAccount, type Reach } from "./repoAccountChoice";
import { RepoAccounts } from "./repoAccounts";
import { type ForgeHealthChange, ForgeSignInStore, ForgeSignIns } from "./signIns";
import { StarRead } from "./starRead";

/**
 * The home's wiring where projects live (git integration PRs 1.1-1.3,
 * docs/forge.md): the app's own sign-ins, GitHub's device flow into
 * userData/forges/<host>/, the only GitHub sign-in the app ever reads, and a
 * key the person makes on each host on their own server (GitHub Enterprise;
 * "Hosts on your own server"). Optional by the captain's standing
 * constraint - nothing asks for one until a listing, a private clone or a
 * proposed change needs it. The dev/e2e endpoint overrides are read only by
 * an unpackaged app. The provider files are fenced to this folder, so this
 * is where the app's GitHub and GitLab forges are built.
 */
export type HomeForges = {
  /** The app's own sign-ins where projects live (PR 1.2): optional, one per host. */
  signIns: ForgeSignIns;
  /** Each project's forge, by its host's kind; a kind with none here is a plain Git host. */
  forgeFor: ReturnType<typeof createForgeResolver>;
  /** A host's own GitHub or GitLab, with no project: what the gateway reads and writes as the account. */
  accountForge: (host?: string) => Forge;
  /**
   * What the first mate's own tools ask of where projects live (PR 1.2):
   * locate_project's listing, and the refusal a clone gets from a host
   * whose sign-in the app lacks.
   */
  access: NonNullable<FirstmateAgentOptions["forges"]>;
  /** The person's open proposed changes where their projects live: the `forge.changes` read. */
  changes: () => Promise<ForgeChangesView>;
  /** The login of another account of the host that the origin's repository acts as; none when the default does. */
  refusedAccount: (origin: string) => string | undefined;
  /**
   * Before a clone: the account that acts for the origin, chosen and saved
   * when the host has two or more and the repository has none yet, else the
   * default's. Undefined where no GitHub account is signed in.
   */
  prepareClone: (origin: string) => Promise<{ host: string; login: string } | undefined>;
  /** The projects on a host the app knows, as its sign-in lists them. */
  projects: (host: string) => Promise<ForgeProject[]>;
  /** The same, and whether the listing read every project or stopped at its page budget. */
  projectsListed: (host: string) => Promise<ForgeProjectListing>;
  /** The integrations read the github.com sign-in: each change to the sign-ins is one of theirs. */
  attachIntegrations: (changed: () => void) => void;
  /**
   * A sign-in where projects live, as the captain meets it (PR 1.2), once
   * the crew holds the stack; then the first read of every sign-in.
   */
  attachCrew: (crew: {
    supervisor: Pick<
      CrewSupervisor,
      "cards" | "resumeForgeSignInTasks" | "retryExtraAccountWaits" | "finishCardForgeSignIn"
    >;
    tasks: Pick<TaskService, "listLive">;
    broadcastEvent: (event: FmEvent) => void;
    /** The version tracking record, where the star ask keeps the github.com sign-in's answer. */
    settings: TrackingStore;
    /** Retries failed project-setup clones waiting on `host`; returns how many resumed. */
    resumeProjectSetups?: (host: string) => Promise<number>;
  }) => void;
};

export function startHomeForges(options: {
  host: Pick<HostCapabilities, "app">;
  paths: Pick<AppPaths, "forgesDir">;
  repos: RepoRegistry;
  /** The sign-ins' view, pushed to the window on each change. */
  push: (view: ReturnType<ForgeSignIns["view"]>) => void;
  /**
   * Waited on before a merge or an opened change, which cannot be taken back
   * (`SettledBeforeAct`, docs/devices.md "Before an act that cannot be undone").
   */
  beforeAct?: () => Promise<void>;
}): HomeForges {
  const { host, paths, repos } = options;
  const forgeEndpoints = { packaged: host.app.packaged };
  // Every GitHub read the app makes, through one store of answers GitHub
  // tagged: an unchanged answer is a 304 that spends no allowance (INF-2149).
  const githubReads = conditionalGets();
  let onForgeHealth: (change: ForgeHealthChange) => void = () => {};
  let onForgeRenewed: (forgeHost: string, login?: string) => void = () => {};
  let onRepoAccount: (forgeHost: string) => void = () => {};
  let integrationsChanged: () => void = () => {};
  const projectsOnForge = (forgeHost: string) =>
    repos.list().filter((repo) => repo.host?.name === forgeHost).length;
  const signInStore = new ForgeSignInStore(paths.forgesDir);
  const repoAccounts = new RepoAccounts(signInStore);
  const forgeSignIns = new ForgeSignIns({
    store: signInStore,
    providers: forgeSignInProviders({ ...forgeEndpoints, githubFetch: githubReads }),
    servers: forgeSignInServers({ ...forgeEndpoints, githubFetch: githubReads }),
    projectHosts: () =>
      repos
        .list()
        .flatMap((repo) =>
          repo.host?.name && repo.host.kind !== "git"
            ? [{ host: repo.host.name, kind: repo.host.kind }]
            : [],
        ),
    // A host now known: its projects stamped plain Git hosts are its kind's.
    onSignedIn: (known) => repos.stampKnownHosts([known]),
    projectsOn: (forgeHost) => projectsOnForge(forgeHost),
    push: (view) => {
      options.push(view);
      integrationsChanged();
    },
    onHealthChange: (change) => onForgeHealth(change),
    onRenewed: (forgeHost, login) => onForgeRenewed(forgeHost, login),
    onRepoAccount: (forgeHost) => onRepoAccount(forgeHost),
    // A GitHub host may sign in through the person's own GitHub CLI instead (docs/forge.md).
    cli: githubCliFor(forgeEndpoints),
    log: (message) => console.info(message),
  });
  // A host known by a sign-in on file, or a `.ghe.com` host by its name,
  // whose projects an earlier run stamped plain Git hosts.
  repos.stampKnownHosts(forgeSignIns.knownHosts());
  // The GitHub account that acts for a repository: the one named, else its saved choice, else the host's default.
  const accountOf = (forgeHost: string, location: ForgeLocation): string | undefined =>
    location.account ??
    (location.owner && location.name
      ? repoAccounts.get(forgeHost, location.owner, location.name)
      : undefined);
  const githubForge = (location: ForgeLocation) => {
    const forgeHost = location.host ?? GITHUB_COM;
    const account = accountOf(forgeHost, location);
    return new GitHubForge(location, {
      fetch: githubReads,
      token: () => forgeSignIns.token(forgeHost, account),
      apiBaseUrl: githubApiBaseFor(forgeHost, forgeEndpoints),
      onSignInRejected: () => forgeSignIns.rejected(forgeHost, account),
    });
  };
  // What an account may do in a repository, from the host's own answer about it.
  const reachOf =
    (forgeHost: string, owner: string, name: string) =>
    async (login: string): Promise<Reach> => {
      const forge = githubForge({
        kind: "github",
        host: forgeHost,
        dir: "",
        owner,
        name,
        account: login,
      });
      try {
        const answer = await forge.api.call("GET", `/repos/${owner}/${name}`);
        // A refused sign-in or a spent allowance says nothing about the repository, so it must not pick for good.
        if (answer.status === 404) return "none";
        if (answer.status !== 200) return "unknown";
        const permissions = (JSON.parse(answer.body) as { permissions?: { push?: boolean } })
          .permissions;
        return permissions?.push === true ? "push" : "read";
      } catch {
        return "unknown";
      }
    };
  // A repository on a host with two or more accounts gets its account once:
  // a saved choice, the person's own included, is never chosen again.
  const chooseAccountFor = async (
    origin: string | null | undefined,
  ): Promise<{ host: string; login: string } | undefined> => {
    const where = forgeOf(origin, forgeSignIns.knownHosts());
    if (where.kind !== "github" || !where.host || !where.owner || !where.name) return undefined;
    const accounts = forgeSignIns.accounts(where.host);
    if (accounts.length < 2) return undefined;
    // A repository that only acts as its owner-named account still gets that choice saved, so Settings shows it.
    const saved = forgeSignIns.repoAccounts.saved(where.host, where.owner, where.name);
    if (saved) return { host: where.host, login: saved };
    const login = await chooseRepoAccount({
      owner: where.owner,
      accounts,
      reach: reachOf(where.host, where.owner, where.name),
    });
    if (!login) return undefined;
    forgeSignIns.setRepoAccount(where.host, where.owner, where.name, login);
    return { host: where.host, login };
  };
  const chooseMissingAccounts = async (): Promise<void> => {
    for (const repo of repos.list()) {
      await chooseAccountFor(repo.origin).catch((caught: unknown) => {
        console.warn("[forge] choosing a repository's account failed:", caught);
      });
    }
  };
  const gitlabForge = (location: ForgeLocation) => {
    const forgeHost = location.host ?? "gitlab.com";
    return new GitLabForge(location, {
      token: () => forgeSignIns.token(forgeHost),
      apiBaseUrl: gitlabApiBaseFor(forgeHost, forgeEndpoints),
      onSignInRejected: () => forgeSignIns.rejected(forgeHost),
    });
  };
  const bitbucketForge = (location: ForgeLocation): Forge => {
    const forgeHost = location.host ?? "bitbucket.org";
    // Any address but bitbucket.org is a Bitbucket Data Center server.
    if (forgeHost !== "bitbucket.org")
      return new DataCenterForge(location, {
        token: () => forgeSignIns.token(forgeHost),
        serverUrl: bitbucketDataCenterBaseFor(forgeHost, forgeEndpoints),
        onSignInRejected: () => forgeSignIns.rejected(forgeHost),
      });
    return new BitbucketForge(location, {
      token: () => forgeSignIns.token(forgeHost),
      apiBaseUrl: bitbucketApiBaseFor(forgeHost, forgeEndpoints),
      onSignInRejected: () => forgeSignIns.rejected(forgeHost),
    });
  };
  // Which forge serves each kind of host: GitHub's and GitLab's, each on its
  // public host and on the person's own server, and Bitbucket's, Cloud's at
  // bitbucket.org and Data Center's on a server. A kind with none here is a
  // plain Git host.
  const kindForges: Record<ChangeRequestKind, (location: ForgeLocation) => Forge> = {
    github: githubForge,
    gitlab: gitlabForge,
    bitbucket: bitbucketForge,
  };
  const forgeBindings: ForgeBindings = kindForges;
  const resolve = createForgeResolver(forgeBindings);
  const beforeAct = options.beforeAct;
  const forgeFor: ReturnType<typeof createForgeResolver> = beforeAct
    ? (repo, fallbackDir) => settledFirst(resolve(repo, fallbackDir), beforeAct)
    : resolve;
  const forgeOnHost = (
    forgeHost: string,
    account?: string,
  ):
    | (Pick<Forge, "listProjects" | "listProjectsPaged" | "findProject"> & {
        nestedNamespace?: boolean;
      })
    | undefined => {
    const kind = kindOfHost(forgeHost, forgeSignIns.knownHosts());
    return forgeBindings[kind]?.({
      kind,
      host: forgeHost,
      dir: "",
      ...(account ? { account } : {}),
    });
  };
  // Every account of the host lists what it can reach; a project two accounts reach is listed once.
  const listedBy = async (forgeHost: string): Promise<ForgeProjectListing> => {
    const logins = forgeSignIns.accounts(forgeHost).map((account) => account.login);
    const forges = (logins.length > 1 ? logins : [null]).flatMap((login) => {
      const forge = forgeOnHost(forgeHost, login ?? undefined);
      return forge ? [forge] : [];
    });
    const lists = await Promise.all(
      forges.map(async (forge) =>
        forge.listProjectsPaged
          ? forge.listProjectsPaged()
          : { projects: await forge.listProjects(), complete: true },
      ),
    );
    const seen = new Map<string, ForgeProject>();
    for (const list of lists)
      for (const project of list.projects) seen.set(project.fullName.toLowerCase(), project);
    return { projects: [...seen.values()], complete: lists.every((list) => list.complete) };
  };
  const projectsListed = async (forgeHost: string): Promise<ForgeProjectListing> => {
    const known = forgeSignIns.view().hosts.some((entry) => entry.host === forgeHost);
    if (!known || !forgeOnHost(forgeHost))
      throw new Error(
        "This app does not know that project host yet. Ask your first mate to add it.",
      );
    return listedBy(forgeHost);
  };
  const access: HomeForges["access"] = {
    remoteProjects: (name: string, foundLocally: boolean) =>
      remoteProjectsText({
        name,
        foundLocally,
        hosts: forgeSignIns.view().hosts.flatMap((entry) => {
          const forge = forgeOnHost(entry.host);
          if (!forge) return [];
          return [
            {
              host: entry.host,
              name: entry.name,
              signedIn: forgeSignIns.isSignedIn(entry.host),
              login: forgeSignIns.loginOf(entry.host),
              list: () => listedBy(entry.host),
              ...(forge.findProject ? { find: forge.findProject.bind(forge) } : {}),
              ...(forge.nestedNamespace ? { nestedNamespace: true } : {}),
            },
          ];
        }),
      }),
    signInOn: (forgeHost: string, origin?: string | null) => {
      const where = forgeOf(origin, forgeSignIns.knownHosts());
      const account =
        where.owner && where.name
          ? forgeSignIns.repoAccounts.get(forgeHost, where.owner, where.name)
          : undefined;
      return forgeSignIns.signInOn(forgeHost, account);
    },
  };
  // The `forge.changes` panel read: every host with a sign-in, read with it
  // - github.com, each GitHub Enterprise host, gitlab.com, each GitLab
  // server and Bitbucket Cloud (a Bitbucket Data Center server is not read
  // here yet) - newest first across them. A host
  // that cannot be read this time answers nothing, never a guess.
  const changes = async (): Promise<ForgeChangesView> => {
    const hosts = forgeSignIns.view().signIns.flatMap((row) => {
      const kind = changeRequestKind(kindOfHost(row.host, forgeSignIns.knownHosts()));
      return kind ? [{ host: row.host, kind, login: row.extra ? row.login : null }] : [];
    });
    const openChanges: Record<
      ChangeRequestKind,
      (forgeHost: string, token: string, login?: string | null) => Promise<ForgeChangeRow[]>
    > = {
      github: async (forgeHost, token, login) => {
        try {
          return await readOpenChanges({
            host: forgeHost,
            token,
            apiBaseUrl: githubApiBaseFor(forgeHost, forgeEndpoints),
          });
        } catch (caught) {
          if (isSignInForgeFailure(caught)) forgeSignIns.rejected(forgeHost, login);
          throw caught;
        }
      },
      gitlab: (forgeHost, token) =>
        readGitLabOpenChanges({
          host: forgeHost,
          token: async () => token,
          apiBaseUrl: gitlabApiBaseFor(forgeHost, forgeEndpoints),
          onSignInRejected: () => forgeSignIns.rejected(forgeHost),
        }),
      // Any address but bitbucket.org is a Bitbucket Data Center server.
      bitbucket: async (forgeHost, token) =>
        forgeHost !== "bitbucket.org"
          ? readDataCenterOpenChanges({
              host: forgeHost,
              token: async () => token,
              serverUrl: bitbucketDataCenterBaseFor(forgeHost, forgeEndpoints),
              onSignInRejected: () => forgeSignIns.rejected(forgeHost),
            })
          : readBitbucketOpenChanges({
              host: forgeHost,
              token: async () => token,
              apiBaseUrl: bitbucketApiBaseFor(forgeHost, forgeEndpoints),
              onSignInRejected: () => forgeSignIns.rejected(forgeHost),
            }),
    };
    if (hosts.length === 0) return { signedIn: false, reachable: true, changes: [] };
    let reachable = true;
    const rows: ForgeChangeRow[] = [];
    const seen = new Set<string>();
    for (const { host: forgeHost, kind, login } of hosts) {
      const read = openChanges[kind];
      const token = await forgeSignIns.token(forgeHost, login);
      if (!token) continue;
      try {
        for (const row of await read(forgeHost, token, login)) {
          // A repository two accounts reach shows its change once.
          const identity = row.url;
          if (seen.has(identity)) continue;
          seen.add(identity);
          rows.push(row);
        }
      } catch {
        reachable = false;
      }
    }
    rows.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    return { signedIn: true, reachable, changes: rows };
  };
  // Git that never prompts, and answers GitHub only with that sign-in:
  // every child the core starts carries the app's helper (hostEnv.ts). The
  // hosts are read at each spawn, so a GitHub Enterprise sign-in made since
  // is answered by the app's alone too.
  configureGitSignIn({
    pathHosts: () =>
      forgeSignIns.gitHosts().filter((forgeHost) => forgeSignIns.accounts(forgeHost).length > 1),
    askpass: host.app.packaged
      ? join(host.app.resourcesDir, "git-askpass")
      : join(host.app.appDir, "resources", "git-askpass"),
    signInDir: paths.forgesDir,
    hosts: () => forgeSignIns.gitHosts(),
  });
  return {
    signIns: forgeSignIns,
    refusedAccount: (origin) => {
      const where = forgeOf(origin, forgeSignIns.knownHosts());
      if (where.kind !== "github" || !where.host || !where.owner || !where.name) return undefined;
      const login = forgeSignIns.repoAccounts.get(where.host, where.owner, where.name);
      const isDefault = login?.toLowerCase() === forgeSignIns.loginOf(where.host)?.toLowerCase();
      // A saved account that was signed out no longer answers: git acts as the default then.
      const held = forgeSignIns
        .accounts(where.host)
        .some((account) => account.login?.toLowerCase() === login?.toLowerCase());
      return login && !isDefault && held ? login : undefined;
    },
    prepareClone: async (origin) => {
      const chosen = await chooseAccountFor(origin).catch(() => undefined);
      if (chosen) return chosen;
      // One account, or none could be chosen: the default acts, and a refusal names it.
      const where = forgeOf(origin, forgeSignIns.knownHosts());
      const login = where.kind === "github" && where.host ? forgeSignIns.loginOf(where.host) : null;
      return where.host && login ? { host: where.host, login } : undefined;
    },
    forgeFor,
    accountForge: (forgeHost = GITHUB_COM) => {
      const kind =
        changeRequestHostAt(forgeHost)?.kind ??
        changeRequestKind(
          forgeSignIns.knownHosts().find((entry) => entry.host === forgeHost)?.kind,
        ) ??
        "github";
      return kindForges[kind]({ kind, host: forgeHost, dir: "" });
    },
    access,
    changes,
    projects: async (forgeHost) => (await projectsListed(forgeHost)).projects,
    projectsListed,
    attachIntegrations: (changed) => {
      integrationsChanged = changed;
    },
    attachCrew: ({ supervisor, tasks, broadcastEvent, settings, resumeProjectSetups }) => {
      // The release note's star ask (docs/release-notes.md "The star ask"):
      // read whenever the github.com sign-in reads ok, so the next note,
      // built offline at startup, knows the answer.
      const starRead = new StarRead({
        store: settings,
        signedIn: () => forgeSignIns.stateOf(GITHUB_COM) === "ok",
        get: (path) => {
          const api = githubForge({ kind: "github", host: GITHUB_COM, dir: "" }).api;
          if (!api) return Promise.reject(new Error("GitHub's API is not reachable here"));
          return api.call("GET", path);
        },
        now: Date.now,
      });
      const waitingChangesOn = (forgeHost: string): number => {
        const onHost = new Set(
          repos
            .list()
            .filter((repo) => repo.host?.name === forgeHost)
            .map((repo) => repo.id),
        );
        return tasks
          .listLive()
          .filter(
            (task) =>
              task.status === "active" &&
              task.repoId !== null &&
              onHost.has(task.repoId) &&
              (task.delivery?.changeLabel !== undefined || task.delivery?.prNumber !== undefined),
          ).length;
      };
      const onSignInReady = (forgeHost: string, forgeName?: string) => {
        supervisor.cards.hostCards.clearAuthDecisionCard(forgeSignInCardId(forgeHost));
        void supervisor.resumeForgeSignInTasks(forgeHost);
        void (async () => {
          const resumedSetups = (await resumeProjectSetups?.(forgeHost)) ?? 0;
          supervisor.finishCardForgeSignIn(forgeHost, forgeName, {
            suppressWake: resumedSetups > 0,
          });
        })().catch((caught: unknown) => {
          console.warn("[forge] sign-in resume failed:", caught);
        });
      };
      // The one host card when the host refused it - "sign in again", gone
      // the moment the host answers again - and a feed line when the host
      // cannot be reached, when a project lives there, or when a sign-in
      // succeeds. Nothing at all while nothing is signed in.
      onForgeHealth = (change) => {
        if (change.login) {
          // Another account of the host has its own card, named for it; the host's card and held tasks stay the default's.
          const accountCard = forgeSignInCardId(change.host, `as-${change.login.toLowerCase()}`);
          if (change.to === "needs_reauth") {
            supervisor.cards.hostCards.addForgeSignInCard(
              accountCard,
              change.host,
              change.name,
              0,
              {
                account: change.login,
              },
            );
          } else if (change.to === "ok" || change.to === "none") {
            // An unreachable host leaves the card up, as the default's card stays.
            supervisor.cards.hostCards.clearAuthDecisionCard(accountCard);
          }
          if (change.to === "ok") {
            // Tasks held for this account's sign-in try again; one still refused is held again.
            void supervisor.resumeForgeSignInTasks(change.host, change.login);
            void resumeProjectSetups?.(change.host);
            void chooseMissingAccounts();
          } else if (change.to === "none") {
            // The account left its place (signed out, or made the default): its waits would never end.
            void supervisor.retryExtraAccountWaits(change.host);
          }
          const note = forgeHealthNoteLine(change, 0);
          if (note) broadcastEvent({ type: "firstmate_note", ...note });
          return;
        }
        const cardId = forgeSignInCardId(change.host);
        if (change.to === "needs_reauth") {
          supervisor.cards.hostCards.addForgeSignInCard(
            cardId,
            change.host,
            change.name,
            waitingChangesOn(change.host),
            { cli: forgeSignIns.wayOf(change.host) === "cli" },
          );
        } else if (change.to === "ok") {
          onSignInReady(change.host, change.name);
        } else if (change.to === "none") {
          supervisor.cards.hostCards.clearAuthDecisionCard(cardId);
        }
        if (change.host === GITHUB_COM && change.to === "ok") void starRead.read();
        const note = forgeHealthNoteLine(change, projectsOnForge(change.host));
        if (note) broadcastEvent({ type: "firstmate_note", ...note });
      };
      // Another account for a repository: a task held on an account's own
      // sign-in tries again, as it now acts as the one chosen.
      onRepoAccount = (forgeHost) => void supervisor.retryExtraAccountWaits(forgeHost);
      // A short-lived sign-in renewed itself (health stays ok, so no change
      // above fires): a card a git refusal raised for the ended one comes
      // down, and the work it held goes again.
      onForgeRenewed = (forgeHost, login) => {
        if (login) {
          supervisor.cards.hostCards.clearAuthDecisionCard(
            forgeSignInCardId(forgeHost, `as-${login.toLowerCase()}`),
          );
          void supervisor.resumeForgeSignInTasks(forgeHost, login);
          return;
        }
        onSignInReady(forgeHost, forgeSignIns.nameOf(forgeHost));
      };
      // The first read of every sign-in, at boot, below the UI - after the
      // health log dates this start and the sign-in on file.
      forgeSignIns.recordApp("start");
      void forgeSignIns.checkHealth().then(() => chooseMissingAccounts());
    },
  };
}

/**
 * The forge with its acts that cannot be taken back - opening a change,
 * merging one, and merging past the rules - each waiting on `beforeAct`
 * first. Every read stays as it was.
 */
function settledFirst(forge: Forge, beforeAct: () => Promise<void>): Forge {
  const openChange = forge.openChange.bind(forge);
  const putIn = forge.putIn.bind(forge);
  forge.openChange = async (...args) => {
    await beforeAct();
    return openChange(...args);
  };
  forge.putIn = async (...args) => {
    await beforeAct();
    return putIn(...args);
  };
  const skipping = forge.putInSkippingRules?.bind(forge);
  if (skipping)
    forge.putInSkippingRules = async (...args) => {
      await beforeAct();
      return skipping(...args);
    };
  return forge;
}
