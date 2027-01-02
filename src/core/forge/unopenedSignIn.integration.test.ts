/**
 * A sign-in that is on file while this computer's secret store will not open
 * it (issue #2739; docs/forge.md, "A kept sign-in that will not open"): git
 * through the app, the app's own requests, the crew's words and a waiting
 * task's card each say so, name the computer and point to its unlock before
 * a new sign-in, and none says "not signed in". The sign-ins, the git
 * endpoint, git itself and the home's wiring are the real ones; the store is
 * disposable custody and the host's API a stand-in.
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import type { HostCapabilities } from "@core/host";
import { forgeSignInCardId } from "@shared/forges";
import { refusalLine } from "@shared/gitRefusals";
import { plainProblem } from "@shared/plainProblem";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import {
  type DisposableCustody,
  disposableCustody,
} from "../../../tests/helpers/disposableCustody";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv, withTaskGitKey } from "../hostEnv";
import { ChangeContext, crewSignInText } from "../orchestrator/changeContext";
import { isWaitingSignInCard } from "../orchestrator/forgeSignInWaits";
import { notSignedInRefusal } from "../orchestrator/settleRefusals";
import { readPlacementFacts } from "../placed/placementFacts";
import type { TaskRecord } from "../storage/taskRecordTypes";
import { forgeAuthRequired } from "../workspace/forgeAuth";
import type { Forge, ForgeChange } from "./forge";
import { type GitRouteHandle, openGitRoute } from "./gitEndpoint/openGitRoute";
import { startHomeForges } from "./homeForges";
import { BitbucketClient } from "./providers/bitbucket/client";
import { DataCenterClient } from "./providers/bitbucket/dataCenterClient";
import { sendMerge } from "./sendMerge";
import {
  type ForgeRenewal,
  type ForgeSignInProvider,
  ForgeSignInStore,
  ForgeSignIns,
} from "./signIns";
import { type ForgeSignInValues, sealedSignInValues, secretsSignInValues } from "./signInValues";

fakeCrewTimersEachTest();

const KEY = "ATATT3xFfGF0disposable_first-key=0A1B2C3D";
const HOME_UNLOCK = "under Secrets, press Unlock or check again";

let route: GitRouteHandle | undefined;
afterEach(() => {
  route?.close();
  route = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** github.com's sign-in, whose token comes only from a renewal; `reachable` false is a host that gives no answer. */
function github() {
  const host = { reachable: true };
  const provider: ForgeSignInProvider = {
    host: "github.com",
    name: "GitHub",
    start: async () => ({
      deviceCode: "d",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      expiresInS: 900,
      intervalS: 5,
    }),
    wait: async () => ({
      outcome: "signed-in",
      token: "gho_first",
      scopes: ["repo"],
      refreshToken: "ghr_1",
      expiresInS: 28_800,
    }),
    whoAmI: async () => ({ state: "ok", login: "octo", status: 200, user: "583231" }),
    renew: async (): Promise<ForgeRenewal> =>
      host.reachable
        ? {
            outcome: "renewed",
            token: "gho_renewed",
            scopes: ["repo"],
            refreshToken: "ghr_2",
            expiresInS: 28_800,
          }
        : { outcome: "unavailable", reason: "connect ECONNREFUSED" },
  };
  return { provider, host };
}

/** The same sign-in after a restart: on file, kept in `values`, with no token in memory; `next` starts again. */
async function signedIn(provider: ForgeSignInProvider, values: () => ForgeSignInValues) {
  const dir = join(scratchDir("infinitary-unopened-"), "forges");
  const service = () =>
    new ForgeSignIns({
      store: new ForgeSignInStore(dir),
      providers: [provider],
      projectsOn: () => 0,
      push: () => {},
      values: values(),
    });
  const first = service();
  await new Promise<void>((done) => {
    void first.signIn("github.com", { onEnd: () => done() });
  });
  expect(await first.token("github.com")).toBe("gho_first");
  return { signIns: service(), next: service };
}

/** That sign-in on a computer that runs work, sealed in `custody`. */
async function restarted(custody: DisposableCustody, provider: ForgeSignInProvider) {
  return (await signedIn(provider, () => sealedSignInValues(custody))).signIns;
}

describe("whether a kept sign-in did not open", () => {
  it("is yes while the store is locked and no once it opens, whatever the host answers then", async () => {
    const custody = disposableCustody();
    const { provider, host } = github();
    const signIns = await restarted(custody, provider);
    expect(signIns.unopened("github.com")).toBe(false);

    custody.state = "locked";
    expect(await signIns.token("github.com")).toBeUndefined();
    expect(signIns.unopened("github.com")).toBe(true);

    // The store opens, but the host gives no answer: nothing is left to unlock.
    custody.state = "open";
    host.reachable = false;
    await signIns.checkNow("github.com");
    expect(await signIns.token("github.com")).toBeUndefined();
    expect(signIns.unopened("github.com")).toBe(false);

    host.reachable = true;
    await signIns.checkNow("github.com");
    expect(await signIns.token("github.com")).toBe("gho_renewed");
    expect(signIns.unopened("github.com")).toBe(false);
  });

  it("is no for a value this computer can never open, and for no sign-in at all", async () => {
    const custody = disposableCustody();
    const signIns = await restarted(custody, github().provider);
    custody.slots.clear();
    expect(await signIns.token("github.com")).toBeUndefined();
    expect(signIns.unopened("github.com")).toBe(false);
    signIns.signOut("github.com");
    expect(signIns.unopened("github.com")).toBe(false);
  });

  it("is no for an entry the home's Secrets no longer keep, which no unlock brings back", async () => {
    const secrets = integrationKeys();
    const { signIns, next } = await signedIn(github().provider, () =>
      secretsSignInValues(secrets.restart()),
    );
    secrets.custody.state = "locked";
    expect(await signIns.token("github.com")).toBeUndefined();
    expect(signIns.unopened("github.com")).toBe(true);

    secrets.custody.state = "open";
    for (const { ref } of await secrets.entries())
      expect(await secrets.keys.forgetHidden(ref)).toBe(true);
    const later = next();
    expect(await later.token("github.com")).toBeUndefined();
    expect(later.unopened("github.com")).toBe(false);
  });
});

describe("git through the app", () => {
  const ORIGIN = "https://github.com/o/r.git";
  async function lsRemote(at: "home" | "work", signIns: ForgeSignIns) {
    const home = scratchDir("infinitary-unopened-git-");
    route = await openGitRoute({
      dir: join(home, "git-endpoint"),
      helper: join(__dirname, "../../../resources/git-credential-infinitary"),
      packaged: true,
      signIns,
      computer: { name: () => "Sam's Mac mini", at },
      resetHosts: () => ["github.com"],
    });
    const env = hostEnv({
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      ...withTaskGitKey(undefined, "task-1")?.env,
    });
    return new Promise<string>((resolve) => {
      execFile("git", ["ls-remote", ORIGIN], { cwd: home, env }, (_error, _stdout, stderr) =>
        resolve(stderr),
      );
    });
  }

  it.each([
    ["home", HOME_UNLOCK, "press Unlock or check again in Settings → Secrets"],
    ["work", "Unlock that computer's own secret store", "unlock the secret store there"],
  ] as const)(
    "names the computer and its unlock on a %s computer, and still waits as a refused sign-in",
    async (at, unlock, plain) => {
      const custody = disposableCustody();
      const signIns = await restarted(custody, github().provider);
      custody.state = "locked";
      const stderr = await lsRemote(at, signIns);
      const said = `Infinitary cannot open its kept sign-in to github.com on Sam's Mac mini now. `;
      expect(stderr).toContain(`remote: ${said}`);
      expect(stderr).toContain(unlock);
      expect(stderr).not.toContain("no sign-in");

      // What keeps one line of it keeps this one, and the task waits for the sign-in it names.
      expect(refusalLine(stderr.split("\n"))).toMatch(new RegExp(`^${said}`));
      const required = forgeAuthRequired(ORIGIN, { stderr });
      expect(required).toMatchObject({ host: "github.com", place: "GitHub", unopened: true });
      expect(required?.message).toContain(said);
      expect(plainProblem(stderr)).toContain("the sign-in it keeps on Sam's Mac mini");
      expect(plainProblem(stderr)).toContain(plain);
      // An Automatic task reads the same refusal before it starts anywhere.
      expect(
        await readPlacementFacts({ tools: [], origin: ORIGIN }, scratchDir("infinitary-unopened-")),
      ).toMatchObject({ projectSignIn: "github.com", projectSignInUnopened: true });
    },
  );
});

describe("the home", () => {
  const ORIGIN = "https://bitbucket.org/field-team/field-notes.git";
  const PROJECT = {
    path: "/unused",
    origin: ORIGIN,
    host: { kind: "bitbucket", name: "bitbucket.org" },
  };

  /** The home's forges over its own folder, as each start of the app builds them. */
  function start(ctx: ReturnType<typeof setup>, custody: DisposableCustody) {
    const forges = startHomeForges({
      host: {
        app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
      } as unknown as Pick<HostCapabilities, "app">,
      paths: ctx.paths,
      repos: ctx.repos,
      push: () => {},
    });
    forges.signIns.keepValuesIn(sealedSignInValues(custody));
    return forges;
  }

  it("refuses its own requests, a crewmate's and a merge by naming the computer and its unlock, until the store opens", async () => {
    vi.stubEnv("INFINITARY_BITBUCKET_API_URL", "https://api.bitbucket.test/2.0");
    const asked = vi.fn<typeof fetch>(async () =>
      Response.json({ type: "user", nickname: "octo", display_name: "Octo Cat", values: [] }),
    );
    vi.stubGlobal("fetch", asked);
    const custody = disposableCustody();
    const ctx = setup(fakeCrewmate());
    const signedIn = await start(ctx, custody).signIns.signInWithKey({
      kind: "bitbucket",
      address: "bitbucket.org",
      key: KEY,
    });
    expect(signedIn).toMatchObject({ ok: true });

    custody.state = "locked";
    asked.mockClear();
    const forges = start(ctx, custody);
    forges.attachCrew({
      supervisor: ctx.supervisor,
      tasks: ctx.tasks,
      broadcastEvent: () => {},
      settings: {} as never,
      computerName: () => "Studio",
    });
    const forge = forges.forgeFor(PROJECT as Parameters<typeof forges.forgeFor>[0]);
    const fact =
      "Infinitary cannot open its kept sign-in to Bitbucket (bitbucket.org) on Studio now";
    const refused = await forge.listProjects().catch((caught: unknown) => caught);
    expect(refused).toMatchObject({ failure: "sign-in", outcome: "failed" });
    expect(String(refused)).toContain(`${fact}. `);
    expect(String(refused)).toContain(HOME_UNLOCK);
    expect(asked).not.toHaveBeenCalled();
    // A write it stops was never sent, on either kind of Bitbucket.
    const token = () => Promise.reject(refused);
    for (const client of [
      new BitbucketClient("bitbucket.org", { token, apiBaseUrl: "https://api.bitbucket.test" }),
      new DataCenterClient("bitbucket.example.com", { token, serverUrl: "https://bitbucket.test" }),
    ])
      await expect(client.write("POST", "/rest/unused", {}, "commenting")).rejects.toMatchObject({
        outcome: "failed",
        failure: "sign-in",
        message: expect.stringContaining(HOME_UNLOCK),
      });
    // A merge it stops after an earlier request left, such as the read of its
    // result, still counts as sent: the error speaks for one request alone.
    const merging = { putIn: token } as unknown as Forge;
    const change: ForgeChange = { number: 1, url: "", branch: "b", headSha: "h" };
    const prepare = (sent: () => void) => void sent();
    await expect(sendMerge(merging, change, "h", "squash", { prepare })).resolves.toMatchObject({
      kind: "refused",
      sent: true,
    });

    const signInFact = ChangeContext.prototype.signInFact.call({} as never, forge, "repo-1");
    const merge = notSignedInRefusal(
      { id: "t1", key: "T-1", title: "Notes" } as TaskRecord,
      signInFact,
    );
    for (const text of [crewSignInText(signInFact), merge.text]) {
      expect(text).toContain(fact);
      expect(text).toContain(HOME_UNLOCK);
      expect(text).not.toContain("Not signed in");
    }
    expect(merge.ways[0]).toMatchObject({ effect: { kind: "open", section: "secrets" } });
    const listed = await forges.access.remoteProjects("notes", false);
    expect(listed).toContain(`${fact}: its projects cannot be listed.`);
    expect(listed).not.toContain("no longer accepts");

    custody.state = "open";
    await expect(forge.listProjects()).resolves.toEqual([]);
    expect(
      crewSignInText(ChangeContext.prototype.signInFact.call({} as never, forge, null)),
    ).toContain("Not signed in to Bitbucket (bitbucket.org)");
  });

  it("puts the unlock before a new sign-in on the card of a task git refused for it", async () => {
    const ctx = setup(fakeCrewmate(), { unopenedForgeSignIn: () => "Sam's <Studio>" });
    const refused = forgeAuthRequired(
      "https://github.com/o/r.git",
      { stderr: "fatal: Authentication failed for 'https://github.com/o/r.git/'" },
      [],
    );
    vi.mocked(ctx.workspace.createTaskWorktree).mockRejectedValueOnce(refused);
    const { taskId } = await ctx.supervisor.intake.commission({
      title: "Field notes",
      intent: intentOf("update the field notes"),
      startAfter: { at: Date.now() - 1 },
    });
    await ctx.supervisor.starts.dispatchQueuedTask(taskId);
    const id = forgeSignInCardId("github.com");
    await vi.waitFor(() => expect(ctx.cards().some((card) => card.id === id)).toBe(true));
    const card = ctx.cards().find((each) => each.id === id);
    expect(card?.title).toBe("Unlock the GitHub sign-in on Sam's <Studio>");
    expect(card?.body).toContain("it keeps on Sam&#39;s &lt;Studio&gt;.");
    expect(card?.body).toContain("press Unlock or check again");
    expect(card?.actions.map(({ label, effect }) => [label, effect])).toEqual([
      ["Open Secrets", { kind: "open", target: "settings", section: "secrets" }],
      ["Sign in to GitHub", { kind: "open", target: "projects", signIn: "github.com" }],
    ]);
    // It comes down by the same rule as any card a waiting task raised.
    expect(card && isWaitingSignInCard(card)).toBe(true);
  });
});
