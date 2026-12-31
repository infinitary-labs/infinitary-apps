import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { ForgeError } from "../../forge";
import { ForgeSignInStore, ForgeSignIns } from "../../signIns";
import { GiteaClient, giteaApiBaseFor } from "./client";
import { GiteaProjects } from "./projects";
import { createGiteaServer, giteaVersionAtLeast } from "./signIn";

// Answers match Gitea 28.4.0 on a throwaway server: bare version number, X-Total-Count, no Link header.
const H = "gitea.example.com";
const API = `https://${H}/api/v1`;
const KEY = "5b7bda7201152fa6b6d08dc6b6b900121cc1c863";
const LIST = "/user/repos?sort=updated&order=desc";
const P1 = `${LIST}&page=1&limit=50`;
const P2 = `${LIST}&page=2&limit=50`;
const FIELD = "synth-owner/field-notes";
const row = (fullName: string, updatedAt: string, isPrivate = false) => ({
  id: 1,
  full_name: fullName,
  private: isPrivate,
  clone_url: `https://${H}/${fullName}.git`,
  html_url: `https://${H}/${fullName}`,
  updated_at: updatedAt,
});
const all = [
  row(FIELD, "2026-12-01T22:19:21Z"),
  row("synth-org/org-repo", "2026-12-01T22:19:26Z"),
  row("synth-owner/secret-notes", "2026-12-01T22:19:24Z", true),
];
const ver = (v: string) => () => Response.json({ version: v });
const usr = () => Response.json({ id: 1, login: "synth-owner", type: "User" });
const pct = (s: string) => s.replace(/./g, (c) => `%${c.charCodeAt(0).toString(16)}`);
const page = (rows: unknown[], total = String(rows.length)) =>
  new Response(JSON.stringify(rows), { headers: { "X-Total-Count": total } });
const mockFetch = (fn: () => Promise<Response> | Response) => vi.fn<typeof fetch>(async () => fn());
const failJson = (status: number, body: unknown) =>
  mockFetch(() => Response.json(body, { status }));
const rejects = (p: Promise<unknown>, failure: string, msg?: string) =>
  expect(p).rejects.toMatchObject(
    msg ? { failure, message: expect.stringContaining(msg) } : { failure },
  );

function srv(answers: Record<string, () => Response>, asked: string[] = []) {
  return vi.fn<typeof fetch>(async (input, init) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe(`token ${KEY}`);
    expect(init?.redirect).toBe("error");
    const u = new URL(String(input));
    const path = u.pathname.replace(/^\/api\/v1/, "") + u.search;
    asked.push(path);
    return answers[path]?.() ?? Response.json({ message: "not found" }, { status: 404 });
  });
}

function signIns(fetcher: typeof fetch) {
  const root = scratchDir("fm-gitea-sign-ins-");
  const servers = [createGiteaServer({ apiBaseFor: () => API, fetch: fetcher })];
  const store = new ForgeSignInStore(root);
  const service = new ForgeSignIns({
    store,
    providers: [],
    servers,
    projectsOn: () => 0,
    push: () => {},
  });
  const sign = (address = H) => service.signInWithKey({ kind: "gitea", address, key: KEY });
  return { service, sign, read: () => new ForgeSignInStore(root).read(H) };
}

const projectsOf = (fetcher: typeof fetch, onSignInRejected?: () => void) =>
  new GiteaProjects(H, {
    token: async () => KEY,
    apiBaseUrl: API,
    fetch: fetcher,
    ...(onSignInRejected ? { onSignInRejected } : {}),
  });
const projectsMap = (map: Record<string, () => Response>, asked?: string[]) =>
  projectsOf(srv(map, asked));

describe("signing in to Gitea with an access token", () => {
  it("keeps a valid key, stores id/login/gitUser, and records the host", async () => {
    const { service, sign, read } = signIns(srv({ "/version": ver("28.4.0"), "/user": usr }));
    expect(await sign()).toEqual({ ok: true, host: H });
    const want = {
      token: KEY,
      kind: "gitea",
      login: "synth-owner",
      user: "1",
      gitUser: "synth-owner",
    };
    expect(read()).toMatchObject(want);
    expect(service.knownHosts()).toEqual([{ host: H, kind: "gitea" }]);
  });

  it("refuses Forgejo, older Gitea, empty or trailing-junk versions, echo logins, 401, unreachable and bad addresses", async () => {
    for (const number of ["11.0.3+gitea-1.22.0", "1.25.5", "", "28 beta of something else"]) {
      const { sign, read } = signIns(srv({ "/version": ver(number), "/user": usr }));
      expect(await sign(), number).toEqual({ ok: false, problem: "not-server", host: H });
      expect(read()).toBeUndefined();
    }
    const echo = signIns(
      srv({
        "/version": ver("28.4.0"),
        "/user": () => Response.json({ id: 1, login: KEY, type: "User" }),
      }),
    );
    expect(await echo.sign()).toMatchObject({ ok: false });
    expect(echo.read()).toBeUndefined();

    const refused = signIns(failJson(401, { message: "token is required" }));
    expect(await refused.sign()).toEqual({ ok: false, problem: "refused", host: H });
    expect(refused.read()).toBeUndefined();

    const down = signIns(
      mockFetch(() => {
        throw new TypeError("fetch failed");
      }),
    );
    expect(await down.sign()).toEqual({ ok: false, problem: "unreachable", host: H });

    const badAddrs = [
      `http://${H}`,
      `https://${H}:8443`,
      `https://${H}:443`,
      `https://synth-owner@${H}`,
      `www.${H}`,
      `git@${H}:${FIELD}.git`,
    ];
    for (const address of badAddrs) {
      const fetcher = srv({ "/version": ver("28.4.0"), "/user": usr });
      const { sign, read } = signIns(fetcher);
      expect(await sign(address), address).toEqual({ ok: false, problem: "address", host: null });
      expect(fetcher).not.toHaveBeenCalled();
      expect(read()).toBeUndefined();
    }
  });

  it("checks release ordering and honors API override only unpackaged", () => {
    for (const ok of ["1.26.0", "1.27.1", "28.4.0", "1.27.0-dev-12-gabc"])
      expect(giteaVersionAtLeast(ok, [1, 26])).toBe(true);
    for (const bad of ["1.25.9", "not a number", "28 beta", "1.26"])
      expect(giteaVersionAtLeast(bad, [1, 26])).toBe(false);
    const env = { INFINITARY_GITEA_API_URL: "http://127.0.0.1:3300/api/v1/" };
    expect(giteaApiBaseFor(H, { packaged: true, env })).toBe(API);
    expect(giteaApiBaseFor(H, { packaged: false, env })).toBe("http://127.0.0.1:3300/api/v1");
    expect(giteaApiBaseFor(H, { packaged: false, env: {} })).toBe(API);
  });
});

describe("Gitea projects", () => {
  it("lists across X-Total-Count pages and marks listings cut at page budget incomplete", async () => {
    const asked: string[] = [];
    const answers = { [P1]: () => page(all.slice(0, 2), "3"), [P2]: () => page(all.slice(2), "3") };
    const full = await projectsMap(answers, asked).listProjectsPaged();
    expect(full.complete).toBe(true);
    expect(full.projects[0]).toEqual({
      fullName: FIELD,
      cloneUrl: `https://${H}/${FIELD}.git`,
      url: `https://${H}/${FIELD}`,
      updatedAt: "2026-12-01T22:19:21Z",
      private: false,
    });
    expect(full.projects.slice(1)).toEqual([
      expect.objectContaining({ fullName: "synth-org/org-repo" }),
      expect.objectContaining({ fullName: "synth-owner/secret-notes", private: true }),
    ]);
    expect(asked).toEqual([P1, P2]);

    const ten = Array.from({ length: 10 }, (_, i) => [
      `${LIST}&page=${i + 1}&limit=50`,
      () => page([all[0]], "999"),
    ]);
    const capped = srv(Object.fromEntries(ten));
    const cut = await projectsOf(capped).listProjectsPaged();
    expect([cut.complete, cut.projects.length]).toEqual([false, 10]);
    expect(capped).toHaveBeenCalledTimes(10);
  });

  it("replaces off-host and alternate-port links and redacts reflected keys in refusals", async () => {
    const rows = [
      {
        ...all[0],
        clone_url: `https://elsewhere.example.net/${FIELD}.git`,
        html_url: `http://insecure.example.net/${FIELD}`,
      },
      { ...all[0], clone_url: `https://${H}:9443/${FIELD}.git` },
    ];
    const listed = await projectsMap({ [P1]: () => page(rows) }).listProjects();
    expect(listed[0]).toMatchObject({
      cloneUrl: `https://${H}/${FIELD}.git`,
      url: `https://${H}/${FIELD}`,
    });
    expect(listed[1]?.cloneUrl).toBe(`https://${H}/${FIELD}.git`);

    const errOf = async (message: string) =>
      (await projectsOf(failJson(500, { message }))
        .listProjects()
        .catch((c: unknown) => c)) as ForgeError;
    const plain = await errOf(`bad request: Authorization: token ${KEY}`);
    expect(plain).toBeInstanceOf(ForgeError);
    expect([plain.message.includes(KEY), plain.message.includes("bad request")]).toEqual([
      false,
      true,
    ]);
    expect((await errOf(`${"x".repeat(280)}${KEY}`)).message).not.toContain(KEY.slice(0, 10));
    const encoded = pct(KEY);
    const pctErr = await errOf(`bad request %E0${encoded}`);
    expect(pctErr.message).not.toContain(encoded.slice(0, 12));
    expect([pctErr.failure, pctErr.message.includes("500")]).toEqual(["transient", true]);
  });

  it("refuses listings and lookups carrying the key in any encoding, while ignoring unreturned fields and judging the sent key", async () => {
    const leaky = { ...all[0], html_url: `https://${H}/${FIELD}?t=${KEY}` };
    const headers = { "content-type": "application/json", "x-total-count": "1" };
    const spells = [
      (s: string) => s,
      (s: string) => s.replace(KEY, `${KEY[0]}\\u0062${KEY.slice(2)}`),
      (s: string) => s.replace(KEY, pct(KEY)),
    ];
    for (const spell of spells) {
      const ans = (body: unknown) => new Response(spell(JSON.stringify(body)), { headers });
      const p = projectsMap({ [P1]: () => ans([leaky]), [`/repos/${FIELD}`]: () => ans(leaky) });
      await rejects(p.listProjects(), "refused");
      await rejects(p.findProject(FIELD), "refused");
    }

    const safe = {
      ...all[0],
      description: `notes ${KEY}`,
      html_url: `https://other.example.com/x?t=${KEY}`,
    };
    expect((await projectsMap({ [P1]: () => page([safe]) }).listProjects())[0]).toMatchObject({
      url: `https://${H}/${FIELD}`,
    });

    const bad = { ...all[0], html_url: `https://${H}/${FIELD}?a=%E0${pct(KEY)}` };
    await rejects(projectsMap({ [P1]: () => page([bad]) }).listProjects(), "refused");

    let kept = KEY;
    const rotated = new GiteaProjects(H, {
      token: async () => kept,
      apiBaseUrl: API,
      fetch: mockFetch(() => {
        kept = "a1f2e3d4c5b6a7980716253443526170899aabbc";
        return page([{ ...all[0], clone_url: `https://${H}/${FIELD}.git?t=${KEY}` }]);
      }),
    });
    await rejects(rotated.listProjects(), "refused");
  });

  it("finds by owner/name, rejects nulls/lists/oversized/wrong shapes, and notifies on 401", async () => {
    const found = projectsMap({ [`/repos/${FIELD}`]: () => Response.json(all[0]) });
    expect(await found.findProject(FIELD)).toMatchObject({ fullName: FIELD });
    for (const missing of ["synth-owner/secret-notes", "synth-owner", "a/b/c"])
      expect(await found.findProject(missing)).toBeNull();

    const bad = projectsMap({
      [P1]: () => page([null]),
      [`/repos/${FIELD}`]: () => Response.json(null),
      "/repos/synth-owner/list": () => Response.json([all[0], all[1]]),
      "/repos/synth-owner/empty": () => Response.json([]),
    });
    for (const fn of [
      () => bad.listProjects(),
      () => bad.findProject(FIELD),
      () => bad.findProject("synth-owner/list"),
      () => bad.findProject("synth-owner/empty"),
    ])
      await rejects(fn(), "transient");

    const rejected = vi.fn();
    await rejects(
      projectsOf(failJson(401, { message: "token is required" }), rejected).listProjects(),
      "sign-in",
    );
    expect(rejected).toHaveBeenCalledTimes(1);

    const get = (f: typeof fetch) =>
      new GiteaClient(H, { token: async () => KEY, apiBaseUrl: API, fetch: f }).get("/user");
    const bigH = mockFetch(
      () => new Response("{}", { headers: { "content-length": String(64 * 1024 * 1024) } }),
    );
    const bigB = mockFetch(() => new Response(JSON.stringify({ version: "x".repeat(300 * 1024) })));
    for (const f of [bigH, bigB]) await rejects(get(f), "refused", "too large");

    const echo = { full_name: `synth-owner/${KEY}` };
    const wrong = projectsMap({
      [P1]: () => Response.json(echo),
      [`/repos/${FIELD}`]: () => Response.json([echo]),
    });
    const objList = projectsMap({ [P1]: () => Response.json({ message: "no" }) });
    for (const fn of [
      () => objList.listProjects(),
      () => wrong.listProjects(),
      () => wrong.findProject(FIELD),
    ])
      await rejects(fn(), "transient", "answer could not be read");
  });
});
