import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { API_RESPONSE_MAX_BYTES } from "../../api";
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
const P1 = `${LIST}&page=1&limit=25`;
const P2 = `${LIST}&page=2&limit=25`;
const F = "synth-owner/field-notes";
const T0 = "2026-12-01T22:19:21Z";
const row = (n: string, updated_at = T0, priv = false) => ({
  id: 1,
  full_name: n,
  private: priv,
  clone_url: `https://${H}/${n}.git`,
  html_url: `https://${H}/${n}`,
  updated_at,
});
const all = [
  row(F),
  row("synth-org/org-repo", "2026-12-01T22:19:26Z"),
  row("synth-owner/secret-notes", "2026-12-01T22:19:24Z", true),
];
const ver = (version: string) => () => Response.json({ version });
const usr = () => Response.json({ id: 1, login: "synth-owner", type: "User" });
const pct = (s: string) => s.replace(/./g, (c) => `%${c.charCodeAt(0).toString(16)}`);
const page = (rows: unknown[], total = String(rows.length)) =>
  new Response(JSON.stringify(rows), { headers: { "X-Total-Count": total } });
const mf = (fn: () => Promise<Response> | Response) => vi.fn<typeof fetch>(async () => fn());
const fail = (status: number, body: unknown) => mf(() => Response.json(body, { status }));
const rej = (p: Promise<unknown>, failure: string, msg?: string) =>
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
  const opts = {
    store: new ForgeSignInStore(root),
    providers: [],
    servers,
    projectsOn: () => 0,
    push: () => {},
  };
  const service = new ForgeSignIns(opts);
  const sign = (address = H) => service.signInWithKey({ kind: "gitea", address, key: KEY });
  return { service, sign, read: () => new ForgeSignInStore(root).read(H) };
}

const projs = (fetcher: typeof fetch, onSignInRejected?: () => void) =>
  new GiteaProjects(H, {
    token: async () => KEY,
    apiBaseUrl: API,
    fetch: fetcher,
    ...(onSignInRejected ? { onSignInRejected } : {}),
  });
const pmap = (m: Record<string, () => Response>, asked?: string[]) => projs(srv(m, asked));

describe("signing in to Gitea with an access token", () => {
  it("keeps a valid key, stores id/login/gitUser, and records the host", async () => {
    const { service, sign, read } = signIns(srv({ "/version": ver("1.25.5"), "/user": usr }));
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
    for (const v of ["11.0.3+gitea-1.22.0", "1.24.7", "", "28 beta of something else"]) {
      const { sign, read } = signIns(srv({ "/version": ver(v), "/user": usr }));
      expect(await sign(), v).toEqual({ ok: false, problem: "not-server", host: H });
      expect(read()).toBeUndefined();
    }
    const echoU = () => Response.json({ id: 1, login: KEY, type: "User" });
    const echo = signIns(srv({ "/version": ver("28.4.0"), "/user": echoU }));
    expect([await echo.sign(), echo.read()]).toEqual([
      expect.objectContaining({ ok: false }),
      undefined,
    ]);

    const refused = signIns(fail(401, { message: "token is required" }));
    expect([await refused.sign(), refused.read()]).toEqual([
      { ok: false, problem: "refused", host: H },
      undefined,
    ]);

    const down = signIns(mf(() => Promise.reject(new TypeError("fetch failed"))));
    expect(await down.sign()).toEqual({ ok: false, problem: "unreachable", host: H });

    const bad =
      `http://${H}|https://${H}:8443|https://${H}:443|https://u@${H}|www.${H}|git@${H}:${F}.git`.split(
        "|",
      );
    for (const address of bad) {
      const fetcher = srv({ "/version": ver("28.4.0"), "/user": usr });
      const { sign, read } = signIns(fetcher);
      expect([await sign(address), read()], address).toEqual([
        { ok: false, problem: "address", host: null },
        undefined,
      ]);
      expect(fetcher).not.toHaveBeenCalled();
    }
  });

  it("checks release ordering and honors API override only unpackaged", () => {
    for (const ok of ["1.25.0", "1.27.1", "28.4.0", "1.27.0-dev-12-gabc"])
      expect(giteaVersionAtLeast(ok, [1, 25])).toBe(true);
    for (const bad of ["1.24.9", "not a number", "28 beta", "1.25"])
      expect(giteaVersionAtLeast(bad, [1, 25])).toBe(false);
    const env = { INFINITARY_GITEA_API_URL: "http://127.0.0.1:3300/api/v1/" };
    expect(giteaApiBaseFor(H, { packaged: true, env })).toBe(API);
    expect(giteaApiBaseFor(H, { packaged: false, env })).toBe("http://127.0.0.1:3300/api/v1");
    expect(giteaApiBaseFor(H, { packaged: false, env: {} })).toBe(API);
  });
});

describe("Gitea projects", () => {
  it("lists across X-Total-Count pages, fits dense fork pages under 256 KiB, and marks listings cut at page budget incomplete", async () => {
    const asked: string[] = [];
    const ans = { [P1]: () => page(all.slice(0, 2), "3"), [P2]: () => page(all.slice(2), "3") };
    const full = await pmap(ans, asked).listProjectsPaged();
    const first = {
      fullName: F,
      cloneUrl: `https://${H}/${F}.git`,
      url: `https://${H}/${F}`,
      updatedAt: T0,
      private: false,
    };
    expect([full.complete, full.projects[0], asked]).toEqual([true, first, [P1, P2]]);
    expect(full.projects.slice(1)).toEqual([
      expect.objectContaining({ fullName: "synth-org/org-repo" }),
      expect.objectContaining({ fullName: "synth-owner/secret-notes", private: true }),
    ]);

    const twenty = Array.from({ length: 20 }, (_, i) => [
      `${LIST}&page=${i + 1}&limit=25`,
      () => page([all[0]], "999"),
    ]);
    const capped = srv(Object.fromEntries(twenty));
    const cut = await projs(capped).listProjectsPaged();
    expect([cut.complete, cut.projects.length]).toEqual([false, 20]);
    expect(capped).toHaveBeenCalledTimes(20);

    // Gitea sends each fork's whole parent (~5.3 KiB/row); 50 exceed 256 KiB while 25 fit per page.
    const mkFork = (i: number) => ({
      ...row(`synth-owner/fork-${i}`),
      fork: true,
      description: "a".repeat(2_400),
      parent: { ...row(`upstream/repo-${i}`), description: "b".repeat(2_400) },
    });
    const forks = Array.from({ length: 50 }, (_, i) => mkFork(i));
    const half = forks.slice(0, 25);
    expect(Buffer.byteLength(JSON.stringify(forks))).toBeGreaterThan(API_RESPONSE_MAX_BYTES);
    expect(Buffer.byteLength(JSON.stringify(half))).toBeLessThan(API_RESPONSE_MAX_BYTES);
    const fPages = { [P1]: () => page(half, "50"), [P2]: () => page(forks.slice(25), "50") };
    const paged = await pmap(fPages).listProjectsPaged();
    expect([paged.complete, paged.projects.length]).toEqual([true, 50]);
    await rej(pmap({ [P1]: () => page(forks, "50") }).listProjects(), "refused", "too large");
  });

  it("replaces off-host and alternate-port links and redacts reflected keys in refusals", async () => {
    const rows = [
      { ...all[0], clone_url: `https://elsewhere.net/${F}.git`, html_url: `http://x.net/${F}` },
      { ...all[0], clone_url: `https://${H}:9443/${F}.git` },
    ];
    const listed = await pmap({ [P1]: () => page(rows) }).listProjects();
    const want = { cloneUrl: `https://${H}/${F}.git`, url: `https://${H}/${F}` };
    expect([listed[0], listed[1]?.cloneUrl]).toEqual([
      expect.objectContaining(want),
      want.cloneUrl,
    ]);

    const errOf = async (m: string): Promise<ForgeError> =>
      (await projs(fail(500, { message: m }))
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
    const leaky = { ...all[0], html_url: `https://${H}/${F}?t=${KEY}` };
    const headers = { "content-type": "application/json", "x-total-count": "1" };
    const spells = [
      (s: string) => s,
      (s: string) => s.replace(KEY, `${KEY[0]}\\u0062${KEY.slice(2)}`),
      (s: string) => s.replace(KEY, pct(KEY)),
    ];
    for (const spell of spells) {
      const ans = (body: unknown) => new Response(spell(JSON.stringify(body)), { headers });
      const p = pmap({ [P1]: () => ans([leaky]), [`/repos/${F}`]: () => ans(leaky) });
      await rej(p.listProjects(), "refused");
      await rej(p.findProject(F), "refused");
    }

    const other = `https://other.example/x?t=${KEY}`;
    const safe = { ...all[0], description: `notes ${KEY}`, html_url: other };
    const ok = await pmap({ [P1]: () => page([safe]) }).listProjects();
    expect(ok[0]).toMatchObject({ url: `https://${H}/${F}` });

    const bad = { ...all[0], html_url: `https://${H}/${F}?a=%E0${pct(KEY)}` };
    await rej(pmap({ [P1]: () => page([bad]) }).listProjects(), "refused");

    let kept = KEY;
    const rotateFetch = mf(() => {
      kept = "a1f2e3d4c5b6a7980716253443526170899aabbc";
      return page([{ ...all[0], clone_url: `https://${H}/${F}.git?t=${KEY}` }]);
    });
    const rOpts = { token: async () => kept, apiBaseUrl: API, fetch: rotateFetch };
    await rej(new GiteaProjects(H, rOpts).listProjects(), "refused");
  });

  it("finds by owner/name, rejects nulls/lists/oversized/wrong shapes, and notifies on 401", async () => {
    const found = pmap({ [`/repos/${F}`]: () => Response.json(all[0]) });
    expect(await found.findProject(F)).toMatchObject({ fullName: F });
    for (const m of ["synth-owner/secret-notes", "synth-owner", "a/b/c"])
      expect(await found.findProject(m)).toBeNull();

    const bad = pmap({
      [P1]: () => page([null]),
      [`/repos/${F}`]: () => Response.json(null),
      "/repos/synth-owner/list": () => Response.json([all[0], all[1]]),
      "/repos/synth-owner/empty": () => Response.json([]),
    });
    await rej(bad.listProjects(), "transient");
    for (const name of [F, "synth-owner/list", "synth-owner/empty"])
      await rej(bad.findProject(name), "transient");

    const rejected = vi.fn();
    const unauth = projs(fail(401, { message: "token is required" }), rejected);
    await rej(unauth.listProjects(), "sign-in");
    expect(rejected).toHaveBeenCalledTimes(1);

    const get = (f: typeof fetch) =>
      new GiteaClient(H, { token: async () => KEY, apiBaseUrl: API, fetch: f }).get("/user");
    const bigHdr = { headers: { "content-length": String(64 * 1024 * 1024) } };
    const bigH = mf(() => new Response("{}", bigHdr));
    const bigB = mf(() => new Response(JSON.stringify({ version: "x".repeat(300 * 1024) })));
    for (const f of [bigH, bigB]) await rej(get(f), "refused", "too large");

    const echo = { full_name: `synth-owner/${KEY}` };
    const wrong = pmap({
      [P1]: () => Response.json(echo),
      [`/repos/${F}`]: () => Response.json([echo]),
    });
    const objList = pmap({ [P1]: () => Response.json({ message: "no" }) });
    for (const p of [objList.listProjects(), wrong.listProjects(), wrong.findProject(F)])
      await rej(p, "transient", "answer could not be read");
  });
});
