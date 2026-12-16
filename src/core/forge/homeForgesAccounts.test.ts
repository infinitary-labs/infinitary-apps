/**
 * Outside issue 585: with two GitHub accounts signed in at the home, each
 * repository acts as the account that can push to it. Only GitHub's API is a
 * stand-in, answering as a GitHub Enterprise host does; the sign-ins, the
 * account choice and the forge the crew calls are the home's own.
 */
import type { HostCapabilities } from "@core/host";
import { forgeSignInCardId } from "@shared/forges";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { SettingsStore } from "../storage/settingsStore";
import { startHomeForges } from "./homeForges";

fakeCrewTimersEachTest();

const HOST = "octo.ghe.com";
const API = `https://api.${HOST}`;
const ORIGIN = `https://${HOST}/team/notes.git`;
const WORK_KEY = "ghp_disposable_work_key_0123456789";
const HOME_KEY = "ghp_disposable_home_key_0123456789";
const LOGINS: Record<string, string> = { [WORK_KEY]: "work-account", [HOME_KEY]: "home-account" };

afterEach(() => {
  vi.unstubAllGlobals();
});

function homeWithTwoAccounts(repoAnswer: (login: string) => Response) {
  const calls: { path: string; login: string }[] = [];
  const refused = new Set<string>();
  const unreachable = new Set<string>();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const token = new Headers(init?.headers)
        .get("Authorization")
        ?.replace(/^(Bearer|token) /, "");
      const login = token ? LOGINS[token] : undefined;
      if (login && unreachable.has(login)) throw new TypeError("fetch failed");
      const path = String(input).replace(API, "");
      if (!login || refused.has(login))
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      calls.push({ path, login });
      if (path === "/user") return Response.json({ login });
      if (path === "/repos/team/notes") return repoAnswer(login);
      return Response.json({ message: "Not Found" }, { status: 404 });
    }),
  );
  const ctx = setup(fakeCrewmate());
  const forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
    } as unknown as Pick<HostCapabilities, "app">,
    paths: ctx.paths,
    repos: ctx.repos,
    push: () => {},
  });
  forges.attachCrew({
    supervisor: ctx.supervisor,
    tasks: ctx.tasks,
    broadcastEvent: () => {},
    settings: new SettingsStore(ctx.db),
  });
  return { forges, calls, refused, unreachable, cards: ctx.cards, supervisor: ctx.supervisor };
}

async function signInBoth(forges: ReturnType<typeof startHomeForges>) {
  expect(
    await forges.signIns.signInWithKey({ kind: "github", address: HOST, key: WORK_KEY }),
  ).toMatchObject({ ok: true });
  expect(
    await forges.signIns.signInWithKey({ kind: "github", address: HOST, key: HOME_KEY, add: true }),
  ).toMatchObject({ ok: true });
  expect(forges.signIns.accounts(HOST).map((account) => account.login)).toEqual([
    "work-account",
    "home-account",
  ]);
}

describe("two GitHub accounts at the home", () => {
  it("clones and calls the API as the account that can push, not the default", async () => {
    const { forges, calls } = homeWithTwoAccounts((login) =>
      Response.json({ permissions: { push: login === "home-account" } }),
    );
    await signInBoth(forges);

    expect(await forges.prepareClone(ORIGIN)).toEqual({ host: HOST, login: "home-account" });
    expect(forges.signIns.repoAccounts.get(HOST, "team", "notes")).toBe("home-account");

    calls.length = 0;
    const forge = forges.forgeFor({
      origin: ORIGIN,
      path: "",
      host: { kind: "github", name: HOST },
    } as never);
    await (forge as unknown as { api: { call(m: string, p: string): Promise<unknown> } }).api.call(
      "GET",
      "/repos/team/notes",
    );
    expect(calls).toEqual([{ path: "/repos/team/notes", login: "home-account" }]);
  });

  it("chooses nothing when an account's answer was a refusal, and clones as the default", async () => {
    const { forges } = homeWithTwoAccounts((login) =>
      login === "work-account"
        ? Response.json({ permissions: { push: false } })
        : Response.json({ message: "Forbidden" }, { status: 403 }),
    );
    await signInBoth(forges);

    expect(await forges.prepareClone(ORIGIN)).toEqual({ host: HOST, login: "work-account" });
    expect(forges.signIns.repoAccounts.get(HOST, "team", "notes")).toBeUndefined();
  });

  it("treats a 404 as no access and picks the account that can read", async () => {
    const { forges } = homeWithTwoAccounts((login) =>
      login === "work-account"
        ? Response.json({ message: "Not Found" }, { status: 404 })
        : Response.json({ permissions: { push: false } }),
    );
    await signInBoth(forges);

    expect(await forges.prepareClone(ORIGIN)).toEqual({ host: HOST, login: "home-account" });
  });

  it("names the repository's account for the first mate, and for a refused git fetch, only when it is not the default", async () => {
    const { forges } = homeWithTwoAccounts((login) =>
      Response.json({ permissions: { push: login === "home-account" } }),
    );
    await signInBoth(forges);
    await forges.prepareClone(ORIGIN);

    expect(forges.refusedAccount(ORIGIN)).toBe("home-account");
    expect(forges.refusedAccount(`https://${HOST}/home-account/other.git`)).toBe("home-account");
    expect(forges.refusedAccount(`https://${HOST}/unknown/other.git`)).toBeUndefined();
    expect(forges.access.signInOn(HOST, ORIGIN)).toMatchObject({ login: "home-account" });
    expect(forges.access.signInOn(HOST, `https://${HOST}/unknown/other.git`)).toMatchObject({
      login: "work-account",
    });
  });

  it("raises a card for the second account when its sign-in ends and takes it down when it signs in again", async () => {
    const { forges, refused, cards } = homeWithTwoAccounts(() =>
      Response.json({ permissions: { push: true } }),
    );
    await signInBoth(forges);
    const card = forgeSignInCardId(HOST, "as-home-account");

    refused.add("home-account");
    await forges.signIns.checkNow(HOST, "home-account");
    expect(forges.signIns.stateOf(HOST, "home-account")).toBe("needs_reauth");
    await vi.waitFor(() => expect(cards().some((one) => one.id === card)).toBe(true));
    // The default account's own card stays down: it is signed in.
    expect(cards().some((one) => one.id === forgeSignInCardId(HOST))).toBe(false);

    refused.delete("home-account");
    await forges.signIns.checkNow(HOST, "home-account");
    await vi.waitFor(() => expect(cards().some((one) => one.id === card)).toBe(false));
  });

  it("keeps the second account's card up while the host is only unreachable", async () => {
    const { forges, unreachable, cards, supervisor } = homeWithTwoAccounts(() =>
      Response.json({ permissions: { push: true } }),
    );
    await signInBoth(forges);
    const card = forgeSignInCardId(HOST, "as-home-account");
    // A git refusal raised the card while the account's health read still said ok.
    supervisor.cards.hostCards.addForgeSignInCard(card, HOST, HOST, 0, { account: "home-account" });

    await vi.waitFor(() => expect(cards().some((one) => one.id === card)).toBe(true));
    unreachable.add("home-account");
    await forges.signIns.checkNow(HOST, "home-account");
    // Cards come down on a later turn of the loop; give a wrong one time to.
    await vi.advanceTimersByTimeAsync(200);

    expect(forges.signIns.stateOf(HOST, "home-account")).toBe("unavailable");
    expect(cards().some((one) => one.id === card)).toBe(true);
  });

  it("saves the owner-named account for a repository it owns, so Settings shows the account the app uses", async () => {
    const { forges } = homeWithTwoAccounts(() => Response.json({ permissions: { push: true } }));
    await signInBoth(forges);

    await forges.prepareClone(`https://${HOST}/home-account/other.git`);

    expect(forges.signIns.repoAccounts.saved(HOST, "home-account", "other")).toBe("home-account");
  });

  it("resumes only the second account's own waits when it signs in again, and retries them when it leaves its place or a repository changes account", async () => {
    const { forges, refused, supervisor } = homeWithTwoAccounts(() =>
      Response.json({ permissions: { push: true } }),
    );
    const resume = vi.spyOn(supervisor, "resumeForgeSignInTasks").mockResolvedValue();
    const retry = vi.spyOn(supervisor, "retryExtraAccountWaits").mockResolvedValue();
    await signInBoth(forges);

    resume.mockClear();
    refused.add("home-account");
    await forges.signIns.checkNow(HOST, "home-account");
    refused.delete("home-account");
    await forges.signIns.checkNow(HOST, "home-account");
    expect(resume.mock.calls).toEqual([[HOST, "home-account"]]);

    retry.mockClear();
    forges.signIns.setRepoAccount(HOST, "team", "notes", "home-account");
    expect(retry).toHaveBeenCalledWith(HOST);

    retry.mockClear();
    forges.signIns.makeDefault(HOST, "home-account");
    expect(retry).toHaveBeenCalledWith(HOST);

    retry.mockClear();
    forges.signIns.signOut(HOST, "work-account");
    expect(retry).toHaveBeenCalledWith(HOST);
  });

  it("a second account's renewal takes down only its own card and leaves a lapsed default's card up", async () => {
    const { forges, refused, cards, supervisor } = homeWithTwoAccounts(() =>
      Response.json({ permissions: { push: true } }),
    );
    await signInBoth(forges);
    const own = forgeSignInCardId(HOST, "as-home-account");
    const defaults = forgeSignInCardId(HOST);
    // A git refusal raises the second account's card while its health stays ok.
    supervisor.cards.hostCards.addForgeSignInCard(own, HOST, HOST, 0, { account: "home-account" });
    refused.add("work-account");
    await forges.signIns.checkNow(HOST, "work-account");
    await vi.waitFor(() => expect(cards().some((one) => one.id === defaults)).toBe(true));
    expect(cards().some((one) => one.id === own)).toBe(true);

    // This file's GitHub stand-in does not renew tokens, so the hook a renewal
    // calls is called by hand; signIns.test.ts shows ForgeSignIns passes the
    // account's login to it.
    (
      forges.signIns as unknown as {
        options: { onRenewed(host: string, login?: string): void };
      }
    ).options.onRenewed(HOST, "home-account");

    await vi.waitFor(() => expect(cards().some((one) => one.id === own)).toBe(false));
    expect(cards().some((one) => one.id === defaults)).toBe(true);
  });

  it("names no account for a repository whose saved account was signed out", async () => {
    const { forges } = homeWithTwoAccounts((login) =>
      Response.json({ permissions: { push: login === "home-account" } }),
    );
    await signInBoth(forges);
    await forges.prepareClone(ORIGIN);
    expect(forges.refusedAccount(ORIGIN)).toBe("home-account");

    forges.signIns.signOut(HOST, "home-account");

    expect(forges.refusedAccount(ORIGIN)).toBeUndefined();
  });
});
