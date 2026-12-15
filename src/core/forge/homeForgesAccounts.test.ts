/**
 * Outside issue 585: with two GitHub accounts signed in at the home, each
 * repository acts as the account that can push to it. Only GitHub's API is a
 * stand-in, answering as a GitHub Enterprise host does; the sign-ins, the
 * account choice and the forge the crew calls are the home's own.
 */
import type { HostCapabilities } from "@core/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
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
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const token = new Headers(init?.headers)
        .get("Authorization")
        ?.replace(/^(Bearer|token) /, "");
      const login = token ? LOGINS[token] : undefined;
      const path = String(input).replace(API, "");
      if (!login) return Response.json({ message: "Bad credentials" }, { status: 401 });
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
  return { forges, calls };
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
});
