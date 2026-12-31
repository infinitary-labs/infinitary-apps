import { cardSchema } from "@shared/cards";
import { ownChannel } from "@shared/codeNames";
import { integrationKindSchema } from "@shared/integrations";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import { type RepoView, repoHostSchema } from "@shared/repos";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";
import { forgeSignInCard } from "../orchestrator/hostCards";
import { GITEA_SIGN_IN } from "./giteaCompatibility";

const H = "gitea.example.com";
const GH = "github.com";
const SAYS = "Sign in to this server from a window running the latest Infinitary.";
const GT = { kind: "gitea" as const, name: "Gitea" };
const GHE = { kind: "github" as const, name: "GitHub Enterprise" };
const MCP = { kind: "mcp" as const, name: "Custom API" };
const STRIPPED = [[], [], ["sign-in"], ["sign-in-gitea"]];
const KEPT = [["sign-in-gitea"], ["sign-in-gitea-waiting"], ["sign-in"], ["sign-in-gitea"]];
const GH_ONLY = { signIns: [GH], hosts: [GH], servers: ["github"] };

const repo = (id: string, name: string, kind: "gitea" | "github", host: string): RepoView => ({
  id,
  name,
  path: `/projects/${name}`,
  setupKind: "clone",
  kind: "project",
  origin: `https://${host}/acme/${name}.git`,
  host: { kind, name: host },
  delivery: "local-only",
  autonomy: false,
  rigor: "standard",
  runsOn: AUTOMATIC_COMPUTER,
});
const row = (id: string, kind: "github" | "gitea" | "mcp", name: string) => ({
  id,
  kind,
  name,
  account: "octo",
  health: "ok" as const,
  paused: false,
  actions: [],
});
const projects = [repo("r1", "field-notes", "gitea", H), repo("r2", "meter", "github", GH)];
const giteaRow = row("gitea-gitea-example-com-1a2b", "gitea", H);
const snapshot = {
  integrations: [row("github", "github", "GitHub"), giteaRow],
  addable: [GT, MCP],
};
const panel = { rows: [{ kind: "gitea", note: "mine" }], host: { kind: "gitea" } };
const gt = { host: H, name: H, login: "synth-owner", state: "needs_reauth", since: 2, server: GT };
const gh = { host: GH, name: "GitHub", login: "octo", state: "ok", projects: 1, since: 1 };
const hosts = [
  { host: GH, name: "GitHub" },
  { host: H, name: H, server: GT },
];
const servers = [GHE, GT];
const forges = { signIns: [gh, { ...gt, projects: 1 }], hosts, servers, flow: null, ended: null };
const devForges = { signIns: [{ ...gt, state: "ok" }], hosts, servers };
// Device is named like a channel to verify projection keys on frame.channel, not payload text.
const devSignIns = { providers: [], accounts: [], quota: null, forges: devForges };
const computers = [
  { deviceId: "d1", name: "inf:forges", onThisMac: false, reach: "in-reach", signIns: devSignIns },
];

const oldKind = integrationKindSchema.exclude(["gitea"]);
const oldHostKind = repoHostSchema.unwrap().shape.kind.exclude(["gitea"]);
const oldHost = z.object({ kind: oldHostKind, name: z.string().nullable() });
const kindArr = z.array(z.object({ kind: oldKind }).loose());
const oldSnap = z.object({ integrations: kindArr, addable: kindArr }).loose();
const str = (k: "host" | "kind") => z.array(z.object({ [k]: z.string() }).loose());
const oldForges = z
  .object({ signIns: str("host"), hosts: str("host"), servers: str("kind") })
  .loose();
const oldDevs = z.array(z.object({ signIns: z.object({ forges: oldForges }).loose() }).loose());
const shapes = (raw: unknown) => {
  const v = oldForges.parse(raw);
  const f = (xs: Record<string, string>[], k: string) => xs.map((x) => x[k]);
  return {
    signIns: f(v.signIns, "host"),
    hosts: f(v.hosts, "host"),
    servers: f(v.servers, "kind"),
  };
};
const mkCard = (
  id: string,
  host: string,
  kind: "gitea" | "github",
  reauth?: boolean,
  author?: "crewmate",
) => {
  const base = forgeSignInCard(id, host, "host", 0, {
    kind,
    ...(reauth === false ? { reauth } : {}),
  });
  return cardSchema.parse({ ...base, ...(author ? { author } : {}), createdAt: 1 });
};
const cards = [
  mkCard(`card-forge-${H}`, H, "gitea"),
  mkCard("card-forge-gitea.wait.example", "gitea.wait.example", "gitea", false),
  mkCard(`card-forge-${GH}`, GH, "github"),
  // Agent cards with the same action id are not host cards and stay whole.
  mkCard("card-forge-other.example.com", H, "gitea", undefined, "crewmate"),
];
const ids = (list: unknown) => (list as typeof cards).map((c) => c.actions.map((a) => a.id));
const shown = (body: string) => /<p data-gitea-sign-in-elsewhere>.*?<\/p>/s.exec(body)?.[0];
const snapCounts = (raw: unknown) => [
  oldSnap.parse(raw).integrations.length,
  oldSnap.parse(raw).addable.length,
];
const addedView = {
  ...snapshot,
  integrations: [...snapshot.integrations, row("custom-notes", "mcp", "Notes")],
};
const ANSWERS: Record<string, unknown> = {
  "inf:repos:list": projects,
  "inf:repos:setup": { repo: projects[0], created: true },
  "inf:repos:apply-file-settings": projects[0],
  "inf:integrations:list": snapshot,
  "inf:integrations:add": { id: "custom-notes", view: addedView },
  "inf:forges:list": forges,
  "inf:forges:commit-identity": forges,
  "inf:devices:sign-ins": computers,
  "inf:plugins:db": { value: panel },
  "inf:cards:list": cards,
};

type Client = Awaited<ReturnType<typeof connectClient>>;
const push = (c: Client, ch: string) => c.push((p) => ownChannel(p.channel) === ch);

async function expectOlderPushes(c: Client, intCh: string) {
  const rCards = (await push(c, "inf:cards")).payload as typeof cards;
  expect(ids(rCards)).toEqual(STRIPPED);
  expect(rCards[0]?.body).toContain("<p data-gitea-sign-in-elsewhere><span");
  expect(rCards[0]?.body).toContain(SAYS);
  const rInt = await push(c, "inf:integrations");
  expect([rInt.channel, ...snapCounts(rInt.payload)]).toEqual([intCh, 1, 1]);
  expect(shapes((await push(c, "inf:forges")).payload)).toEqual(GH_ONLY);
  const rDevs = oldDevs.parse((await push(c, "inf:devices:sign-ins")).payload)[0]?.signIns.forges;
  expect([rDevs?.signIns, rDevs?.servers]).toEqual([[], [GHE]]);
}

it("projects repos, integrations, settings sign-ins, cards, live pushes and replays for older views", async () => {
  const at = await home({ dispatch: (async (ch) => ANSWERS[ch]) as CoreDispatch });
  const grant = await at.join();
  const [older, olderFm, current] = await Promise.all([
    connectClient(grant, { changes: [] }),
    connectClient(grant, { changes: [], spellings: null }),
    connectClient(grant, { changes: [GITEA_SIGN_IN] }),
  ]);

  const listed = await older.invoke("inf:repos:list", []);
  expect(listed.map((r) => oldHost.parse(r.host).kind)).toEqual(["git", "github"]);
  expect(listed[0]).toMatchObject({ id: "r1", host: { name: H } });
  const clone = { kind: "clone" as const, origin: `https://${H}/a/b.git` };
  expect(oldHost.parse((await older.invoke("inf:repos:setup", [clone])).repo.host).kind).toBe(
    "git",
  );
  const applied = await older.invoke("inf:repos:apply-file-settings", ["r1", "a".repeat(40)]);
  expect(oldHost.parse(applied.host).kind).toBe("git");

  const read = oldSnap.parse(await older.invoke("inf:integrations:list", []));
  expect([read.integrations.map((r) => r.id), read.addable]).toEqual([["github"], [MCP]]);
  const added = await older.invoke("inf:integrations:add", [{ name: "Notes", runs: "npx notes" }]);
  expect(added.id).toBe("custom-notes");
  expect(oldSnap.parse(added.view).integrations.map((e) => e.id)).toEqual([
    "github",
    "custom-notes",
  ]);
  const dbReq = { op: "get" as const, extensionId: "my-panel", key: "rows" };
  expect(await older.invoke("inf:plugins:db", [dbReq])).toEqual({ value: panel });

  expect(shapes(await older.invoke("inf:forges:list", []))).toEqual(GH_ONLY);
  const idArgs: [string, null, string] = [GH, null, "0".repeat(64)];
  expect(shapes(await older.invoke("inf:forges:commit-identity", idArgs))).toEqual(GH_ONLY);
  const devs = oldDevs.parse(await older.invoke("inf:devices:sign-ins", []));
  expect(shapes(devs[0]?.signIns.forges)).toEqual({ ...GH_ONLY, signIns: [] });

  const oldCards = (await older.invoke("inf:cards:list", [])) as typeof cards;
  expect(ids(oldCards)).toEqual(STRIPPED);
  expect(shown(oldCards[0]?.body ?? "")).toContain(SAYS);
  expect(shown(oldCards[1]?.body ?? "")).toContain(SAYS);
  expect(shown(oldCards[2]?.body ?? "")).toBeUndefined();
  expect([oldCards[2], oldCards[3]]).toEqual([cards[2], cards[3]]);

  const currentCh = [
    "inf:repos:list",
    "inf:integrations:list",
    "inf:forges:list",
    "inf:devices:sign-ins",
    "inf:cards:list",
  ] as const;
  for (const ch of currentCh) expect(await current.invoke(ch, [])).toEqual(ANSWERS[ch]);
  const curCards = (await current.invoke("inf:cards:list", [])) as typeof cards;
  expect(curCards[0]?.body).toContain("<p data-gitea-sign-in-elsewhere hidden>");

  const cursor = older.cursor();
  at.events.emit("inf:cards", cards);
  at.events.emit("inf:integrations", snapshot);
  at.events.emit("inf:forges", forges as never);
  at.events.emit("inf:devices:sign-ins", computers as never);
  await expectOlderPushes(older, "inf:integrations");
  await expectOlderPushes(olderFm, "fm:integrations");
  for (const [ch, want] of [
    ["inf:cards", cards],
    ["inf:integrations", snapshot],
    ["inf:forges", forges],
  ] as const)
    expect((await push(current, ch)).payload).toEqual(want);
  for (const c of [older, olderFm, current]) await c.close();

  for (const spellings of [undefined, null]) {
    const opts = { cursor, changes: [], ...(spellings === null ? { spellings: null } : {}) };
    const back = await connectClient(grant, opts);
    expect(back.welcome.catchUp).toBe("replay");
    await expectOlderPushes(back, spellings === null ? "fm:integrations" : "inf:integrations");
    await back.close();
  }
  const curReplay = await connectClient(grant, { cursor, changes: [GITEA_SIGN_IN] });
  const kept = (await push(curReplay, "inf:cards")).payload as typeof cards;
  expect(ids(kept)).toEqual(KEPT);
  expect(kept[0]?.body).toContain("<p data-gitea-sign-in-elsewhere hidden>");
  await curReplay.close();
});
