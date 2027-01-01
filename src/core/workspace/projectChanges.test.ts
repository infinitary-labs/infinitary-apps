import { batchBranchName } from "@shared/batchBranchName";
import type { Card } from "@shared/cards";
import type { DeviceView } from "@shared/devices";
import { said, saidMark } from "@shared/i18n/said";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { RepoPolicyPatch, RepoView } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { BatchNames } from "../batches/batchNames";
import type { CoreDispatch } from "../dispatcher";
import { ProjectChanges } from "./projectChanges";
import type { RepoRegistry } from "./repoRegistry";
import { moveImpact, type RepositoryMove } from "./repositoryMove";

const WEBSITE: RepoView = {
  id: "repo-website",
  name: "website",
  path: "/Users/someone/code/website",
  setupKind: "adopt",
  kind: "project",
  origin: "https://github.com/someone/website.git",
  host: { kind: "github", name: "github.com" },
  delivery: "direct-pr",
  autonomy: false,
  rigor: null,
  runsOn: null,
};

/** What the card for one setting's change shows under `title`: the project's record, then the change. */
async function changeRow(
  project: RepoView,
  changed: RepoPolicyPatch,
  title: string,
  batchNames?: Pick<BatchNames, "prepare">,
) {
  const raised: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
  const changes = new ProjectChanges({
    repos: { get: () => project, checkDetails: async () => {} } as unknown as RepoRegistry,
    ...(batchNames ? { batchNames } : {}),
    devices: () => [],
    raiseCard: (card) => raised.push(card),
    tell: () => {},
  });
  changes.bindDispatch((async (channel: string) => {
    if (channel === "inf:repos:list") return [project];
    throw new Error(`No ${channel} here.`);
  }) as CoreDispatch);
  await changes.request(
    "project-settings",
    { repoId: project.id, changes: changed },
    { kind: "firstmate", wake: "other" },
  );
  const cells = raised[0]?.body.match(
    new RegExp(`<tr><th>${title}</th><td[^>]*>([^<]*)</td><td[^>]*>([^<]*)</td></tr>`),
  );
  return cells?.slice(1);
}

// The design skill's ChangeCard: "The primary Apply change and ghost Not now
// are the only buttons" (INF-407).
describe("the app's exact-change card", () => {
  it("INF-1117: scopes use exact captain words or the existing Before/After change card", async () => {
    let current = { ...WEBSITE, scope: "Our public website." };
    const raised: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
    const changes = new ProjectChanges({
      repos: { get: () => current, checkDetails: async () => {} } as unknown as RepoRegistry,
      devices: () => [],
      raiseCard: (card) => raised.push(card),
      tell: () => {},
    });
    changes.bindDispatch((async (channel: string, args: unknown[]) => {
      if (channel === "inf:repos:list") return [current];
      if (channel === "inf:repos:configure") {
        current = { ...current, ...(args[1] as object) };
        return current;
      }
      throw new Error(`No ${channel} here.`);
    }) as CoreDispatch);
    const scope = "Public website and member announcements.";
    await changes.request(
      "project-settings",
      { repoId: WEBSITE.id, changes: { scope } },
      {
        kind: "firstmate",
        wake: "captain",
        projectWords: true,
        evidence: `Set website's scope to ${scope}`,
      },
    );
    expect(current.scope).toBe(scope);
    expect(raised).toHaveLength(0);
    await changes.request(
      "project-settings",
      { repoId: WEBSITE.id, changes: { scope: null } },
      { kind: "firstmate", wake: "other" },
    );
    expect(current.scope).toBe(scope);
    expect(raised[0]?.body).toContain(scope);
    expect(raised[0]?.body).toContain("Not set");
    await changes.apply(
      raised[0]?.actions[0]?.effect?.kind === "host" ? raised[0].actions[0].effect.arg : undefined,
    );
    expect(current.scope).toBeNull();
  });

  // INF-23525: "The first mate's project settings change follows the same rule": it is refused
  // before a card offers it, and the card for a choice shows which way was chosen.
  it("offers a batch branch name only with the way its check files need", async () => {
    const batchNames: Pick<BatchNames, "prepare"> = {
      prepare: async (_repoId, { batchBranch, batchBranchRules }) => {
        if (!batchBranchRules) throw new Error(`Check files lack ${batchBranch}.`);
        return async () => WEBSITE;
      },
    };
    const rules = (changed: RepoPolicyPatch) =>
      changeRow(WEBSITE, changed, "Checks tied to the old name", batchNames);
    await expect(rules({ batchBranch: "acme/batch-" })).rejects.toThrow(
      "Check files lack acme/batch-.",
    );
    expect(await rules({ batchBranch: "acme/batch-", batchBranchRules: "add-first" })).toEqual([
      "No change",
      "Add acme/batch- first",
    ]);
  });

  // INF-2114: the plan's "the first mate also on your word" reaches Require
  // pull request checks through this card wherever the captain's exact words
  // do not apply, and the project keeps the setting as its no-checks record.
  it("words Require pull request checks from the project's record and the change", async () => {
    const row = (project: RepoView, requireChecks: boolean) =>
      changeRow(project, { requireChecks }, "Require pull request checks");
    expect(await row(WEBSITE, false)).toEqual(["On", "Off"]);
    expect(await row({ ...WEBSITE, noChecks: { at: 1, task: "INF-7" } }, true)).toEqual([
      "Off",
      "On",
    ]);
  });

  // The card says what the click does (docs/helper.md, "Runs on"): a project that loses its origin
  // keeps where it runs, and its first origin moves only one no place was chosen for.
  it("shows Runs on beside a new or removed origin only where the click changes it", async () => {
    const row = (project: RepoView, origin: string | null) =>
      changeRow(project, { origin }, "Runs on");
    for (const runsOn of [CLOUD, "mini-1", AUTOMATIC_COMPUTER]) {
      expect(await row({ ...WEBSITE, runsOn }, null), runsOn).toBeUndefined();
      expect(
        await row({ ...WEBSITE, origin: null, runsOn }, WEBSITE.origin),
        runsOn,
      ).toBeUndefined();
    }
    expect(await row({ ...WEBSITE, origin: null }, WEBSITE.origin)).toEqual([
      "This computer",
      "Automatic",
    ]);
  });

  // INF-23273, "that branch name should be customizable": the first mate's change reaches the
  // person as this card, which names the app's own name where the project has none.
  it("words Batch branch name from the project's record and the change", async () => {
    const row = (project: RepoView, batchBranch: string | null) =>
      changeRow(project, { batchBranch }, "Batch branch name");
    expect(await row(WEBSITE, "acme/batch-")).toEqual(["infinitary-batch/", "acme/batch-"]);
    expect(await row({ ...WEBSITE, batchBranch: "acme/batch-" }, null)).toEqual([
      "acme/batch-",
      "infinitary-batch/",
    ]);
  });

  // INF-8759 piece 2: the first mate can turn a project's "merges need a
  // review" fact on or off, and its card words it from the project's record.
  it("words Merges need a review from the project's record and the change", async () => {
    const row = (project: RepoView, reviewGate: boolean) =>
      changeRow(project, { reviewGate }, "Merges need a review");
    expect(await row(WEBSITE, true)).toEqual(["Off", "On"]);
    expect(
      await row({ ...WEBSITE, reviewGate: { state: "on", at: 1, from: "rules" } }, false),
    ).toEqual(["On", "Off"]);
  });

  // INF-5349: the captain chose "Always show the card: you see both
  // targets, one more click" for a switch between the original project and
  // the fork, even on exact words.
  it("asks a switch between the original project and the fork on the card, naming both targets", async () => {
    const upstream = {
      id: 1,
      fullName: "maker/website",
      origin: "https://github.com/maker/website.git",
    };
    const fork = {
      id: 2,
      fullName: "someone/website",
      origin: "https://github.com/someone/website.git",
    };
    let current: RepoView = {
      ...WEBSITE,
      contribution: { upstream, fork, destination: "upstream" },
    };
    const raised: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
    const configured: unknown[] = [];
    const changes = new ProjectChanges({
      repos: { get: () => current, checkDetails: async () => {} } as unknown as RepoRegistry,
      devices: () => [],
      raiseCard: (card) => raised.push(card),
      tell: () => {},
    });
    changes.bindDispatch((async (channel: string, args: unknown[]) => {
      if (channel === "inf:repos:list") return [current];
      if (channel === "inf:repos:configure") {
        configured.push(args[1]);
        const destination = (args[1] as { contributionDestination: "fork" })
          .contributionDestination;
        current = { ...current, contribution: { upstream, fork, destination } };
        return current;
      }
      throw new Error(`No ${channel} here.`);
    }) as CoreDispatch);
    const answer = await changes.request(
      "project-settings",
      { repoId: WEBSITE.id, changes: { contributionDestination: "fork" } },
      {
        kind: "firstmate",
        wake: "captain",
        projectWords: true,
        evidence: "Switch website to my fork",
      },
    );
    expect(configured).toEqual([]);
    expect(answer.cardId).toBe(raised[0]?.id);
    const cells = raised[0]?.body.match(
      /<tr><th>Target project<\/th><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><\/tr>/,
    );
    expect(cells?.slice(1)).toEqual([
      "Original project (maker/website)",
      "My fork (someone/website)",
    ]);
    await changes.apply(
      raised[0]?.actions[0]?.effect?.kind === "host" ? raised[0].actions[0].effect.arg : undefined,
    );
    expect(configured).toEqual([{ contributionDestination: "fork" }]);
    expect(current.contribution?.destination).toBe("fork");
  });

  it("offers a primary Apply change as the default and a ghost Not now", async () => {
    const raised: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
    const changes = new ProjectChanges({
      repos: { get: (id: string) => (id === WEBSITE.id ? WEBSITE : undefined) } as RepoRegistry,
      devices: () => [],
      raiseCard: (card) => raised.push(card),
      tell: () => {},
    });
    changes.bindDispatch((async (channel: string) => {
      if (channel === "inf:repos:list") return [WEBSITE];
      throw new Error(`No ${channel} here.`);
    }) as CoreDispatch);
    // The first mate asks, with no captain words behind it, to run website
    // on whichever computer has room.
    const { cardId } = await changes.request(
      "project-runs-on",
      { repoId: WEBSITE.id, deviceId: AUTOMATIC_COMPUTER },
      { kind: "firstmate", wake: "other" },
    );
    expect(cardId).toBe(raised[0]?.id);
    expect(
      raised[0]?.actions.map(({ label, variant, default: isDefault }) => ({
        label,
        variant,
        default: isDefault === true,
      })),
    ).toEqual([
      { label: "Apply change", variant: "primary", default: true },
      { label: "Not now", variant: "ghost", default: false },
    ]);
  });
});

// The captain read "Change infra-2?" after a move as the first mate's ask,
// though nobody asked: the app's own look found the folder's address differs.
describe("the card the app's own address look raises", () => {
  it("says the app found a different address in the folder, not that the first mate asks", async () => {
    const saved = {
      ...WEBSITE,
      path: scratchDir("infinitary-address-look-"),
      origin: "git@github.com:someone/website.git",
    };
    const raised: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
    const changes = new ProjectChanges({
      repos: {
        get: () => saved,
        checkDetails: async () => {},
        detectedOrigin: async () => "https://github.com/someone/website.git",
      } as unknown as RepoRegistry,
      devices: () => [],
      raiseCard: (card) => raised.push(card),
      tell: () => {},
    });
    changes.bindDispatch((async (channel: string) => {
      if (channel === "inf:repos:list") return [saved];
      throw new Error(`No ${channel} here.`);
    }) as CoreDispatch);

    await changes.inspect(saved.id);

    expect(raised).toHaveLength(1);
    const body = raised[0]?.body ?? "";
    expect(body.startsWith(saidMark(said("projectsAddressDiffers"), "p"))).toBe(true);
    expect(body.endsWith(saidMark(said("projectsAddressKept"), "p"))).toBe(true);
    expect(body).not.toContain("Your first mate asks");
  });
});

// INF-1582: the project-change owner resolves names before applying or offering a change.
describe("named project placement", () => {
  it("keeps IDs for exact words and proposals, including an offline computer later renamed", async () => {
    let current = { ...WEBSITE };
    let devices: DeviceView[] = [
      { id: "mini-1", name: "Kun's Mac mini", kind: "work", pairedAt: 1, inReach: false },
    ];
    const raised: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
    const sent: unknown[][] = [];
    const changes = new ProjectChanges({
      repos: { get: () => current } as unknown as RepoRegistry,
      devices: () => devices,
      raiseCard: (card) => raised.push(card),
      tell: () => {},
    });
    changes.bindDispatch((async (channel: string, args: unknown[]) => {
      if (channel === "inf:repos:list") return [current];
      if (channel === "inf:devices:runs-on") {
        sent.push(args);
        current = { ...current, runsOn: args[1] as string | null };
        return current;
      }
      throw new Error(`No ${channel} here.`);
    }) as CoreDispatch);
    await changes.request(
      "project-runs-on",
      { repoId: WEBSITE.id, deviceId: "Kun's Mac mini" },
      {
        kind: "firstmate",
        wake: "captain",
        projectWords: true,
        evidence: "Run website on Kun's Mac mini.",
      },
    );
    expect(sent).toEqual([[WEBSITE.id, "mini-1"]]);
    expect(raised).toHaveLength(0);
    current = { ...current, runsOn: null };
    await changes.request(
      "project-runs-on",
      { repoId: WEBSITE.id, deviceId: "Kun's Mac mini" },
      { kind: "firstmate", wake: "other" },
    );
    expect(sent).toHaveLength(1);
    const effect = raised[0]?.actions[0]?.effect;
    if (effect?.kind !== "host") throw new Error("Missing exact-change host effect");
    devices = [
      {
        ...devices[0],
        id: "mini-1",
        name: "Renamed mini",
        kind: "work",
        pairedAt: 1,
        inReach: false,
      },
    ];
    await changes.apply(effect.arg);
    expect(sent).toEqual([
      [WEBSITE.id, "mini-1"],
      [WEBSITE.id, "mini-1"],
    ]);

    devices.push({
      ...devices[0],
      id: "mini-2",
      name: "Renamed mini",
      kind: "work",
      pairedAt: 1,
      inReach: false,
    });
    await expect(
      changes.request(
        "project-runs-on",
        { repoId: WEBSITE.id, deviceId: "Renamed mini" },
        { kind: "firstmate", wake: "captain", projectWords: true, evidence: "Run on Renamed mini" },
      ),
    ).rejects.toThrow(/More than one/);
    devices = [{ id: "view-1", name: "Phone", kind: "view", pairedAt: 1, inReach: false }];
    await expect(
      changes.request(
        "project-runs-on",
        { repoId: WEBSITE.id, deviceId: "Phone" },
        { kind: "firstmate", wake: "other" },
      ),
    ).rejects.toThrow(/No computer/);
    expect(sent).toHaveLength(2);
    expect(raised).toHaveLength(1);
  });
});

// INF-8221's approved plan, the project-file-rules part: a repository joining
// a project by a move brings its rules turned off, and the move card counts
// them, so the captain's Apply move never turns running automations off unsaid.
describe("the move card's words for rules in a repository's files", () => {
  it("says the moving repository's file rules move turned off, and nothing leaves the list", async () => {
    const move: RepositoryMove = {
      repos: [{ id: "repo-website", name: "website", from: "project-web" }],
      sources: [{ id: "project-web", key: "WEB", name: "Web", empties: false }],
      target: { kind: "existing", id: "project-sea", key: "SEA", name: "Sea" },
    };
    const raised: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
    const changes = new ProjectChanges({
      repos: { planMove: () => move } as unknown as RepoRegistry,
      devices: () => [],
      joining: (plan) =>
        moveImpact(plan, {
          tasksJoining: () => [],
          automationsAbout: () => 4,
          fileRulesOf: (repoId) => (repoId === "repo-website" ? 2 : 0),
          runbooksOf: (repoId) => (repoId === "repo-website" ? 1 : 0),
          panelsOf: (repoId) => (repoId === "repo-website" ? 2 : 0),
        }),
      raiseCard: (card) => raised.push(card),
      tell: () => {},
    });
    changes.bindDispatch((async (channel: string) => {
      throw new Error(`No ${channel} here.`);
    }) as CoreDispatch);
    await changes.request(
      "project-move",
      { repoIds: ["repo-website"], project: "project-sea" },
      { kind: "firstmate", wake: "other" },
    );
    const body = (raised[0]?.body ?? "").replaceAll("&#39;", "'");
    expect(body).toContain(
      ">2 automations from the moving repositories' files move to Sea turned off; turn each on again there.<",
    );
    expect(body).not.toContain("leave the list");
    // INF-14675's approved plan, part 1: its runbooks move too, arriving off.
    expect(body).toContain(
      ">1 runbook from the moving repositories' files arrives in Sea off; add it again there to use it.<",
    );
    // Part 2: and its panels.
    expect(body).toContain(
      ">2 panels from the moving repositories' files arrive in Sea off; add each again there to show it.<",
    );
  });
});

// GitHub issue 3290: one choice for every project raised a card for each.
describe("the same change for several projects", () => {
  function fleet() {
    const projects = ["website", "api", "docs"].map(
      (name): RepoView => ({ ...WEBSITE, id: `repo-${name}`, name }),
    );
    const raised = new Map<string, Omit<Card, "author" | "priority" | "status" | "createdAt">>();
    const told: unknown[] = [];
    const changed: unknown[][] = [];
    const refused = new Set<string>();
    const changes = new ProjectChanges({
      repos: {
        get: (id: string) => projects.find((project) => project.id === id),
        checkDetails: async () => {},
      } as unknown as RepoRegistry,
      devices: () => [
        { id: "mini-1", name: "Studio mini", kind: "work", pairedAt: 1, inReach: true },
      ],
      raiseCard: (card) => raised.set(card.id, card),
      standing: (id) => {
        const effect = raised.get(id)?.actions[0]?.effect;
        return effect?.kind === "host" ? effect.arg : undefined;
      },
      withdrawCard: (id) => raised.delete(id),
      tell: (facts) => told.push(facts),
    });
    changes.bindDispatch((async (channel: string, args: unknown[]) => {
      if (channel === "inf:repos:list") return projects.map((project) => ({ ...project }));
      if (refused.has(args[0] as string)) throw new Error("That computer is gone.");
      changed.push([channel, ...args]);
      return {};
    }) as CoreDispatch);
    const offer = (action: "project-settings" | "project-runs-on", value: object) =>
      changes.request(action, value, { kind: "firstmate", wake: "other" });
    const arg = (cardId: string | undefined, button = 0) => {
      const effect = raised.get(cardId ?? "")?.actions[button]?.effect;
      return effect?.kind === "host" ? effect.arg : undefined;
    };
    const ids = projects.map((project) => project.id);
    return { projects, ids, raised, told, changed, refused, changes, offer, arg };
  }

  it("lists a project that has the value or cannot take it, and changes only the rest", async () => {
    const f = fleet();
    f.projects[0] = { ...(f.projects[0] as RepoView), delivery: "local-only", origin: null };
    f.projects[1] = { ...(f.projects[1] as RepoView), delivery: "local-only" };
    const { cardId } = await f.offer("project-settings", {
      repoIds: f.ids,
      changes: { delivery: "direct-pr" },
    });
    await f.offer("project-settings", { repoIds: f.ids, changes: { autonomy: false } });
    // Nothing would change for any project on that second call: still one card.
    expect([...f.raised.keys()]).toEqual([cardId]);
    const body = f.raised.get(cardId ?? "")?.body ?? "";
    expect(body).toMatch(/<tr><th>api<\/th><td>Where changes go<\/td>/);
    expect(body).toMatch(/<th>website<\/th><td>This project is kept on this computer/);
    expect(body).toMatch(/<th>docs<\/th><td[^>]*>Already set this way</);
    await f.changes.apply(f.arg(cardId));
    expect(f.changed.map(([, id]) => id)).toEqual(["repo-api"]);
  });

  it("counts a save that reads the same but still does something as a change", async () => {
    const f = fleet();
    const off = { state: "off", at: 1, from: "person" } as const;
    f.projects[0] = { ...(f.projects[0] as RepoView), reviewGate: off };
    const gate = await f.offer("project-settings", {
      repoIds: f.ids,
      changes: { reviewGate: false },
    });
    await f.changes.apply(f.arg(gate.cardId));
    expect(f.changed.map(([, id]) => id)).toEqual(["repo-api", "repo-docs"]);
    f.changed.length = 0;
    const wait = { name: "next", at: 1, listed: {}, state: "ready" } as const;
    f.projects[1] = { ...(f.projects[1] as RepoView), batchNames: { wait } };
    const name = await f.offer("project-settings", {
      repoIds: f.ids,
      changes: { batchBranch: batchBranchName(f.projects[1] as RepoView) },
    });
    await f.changes.apply(f.arg(name.cardId));
    expect(f.changed.map(([, id]) => id)).toEqual(["repo-api"]);
  });

  it("applies the captain's exact words to every project with no card", async () => {
    const f = fleet();
    f.refused.add("repo-api");
    const { text, cardId } = await f.changes.request(
      "project-settings",
      { repoIds: f.ids, changes: { autonomy: true } },
      { kind: "firstmate", wake: "captain", projectWords: true, evidence: "let them all merge" },
    );
    expect(cardId).toBeUndefined();
    expect(f.raised.size).toBe(0);
    expect(f.changed.map(([, id]) => id)).toEqual(["repo-website", "repo-docs"]);
    expect(JSON.parse(text).notChanged).toEqual([
      { name: "api", reason: "That computer is gone." },
    ]);
  });

  it("sets where every project runs on one card", async () => {
    const f = fleet();
    const { cardId } = await f.offer("project-runs-on", {
      repoIds: f.ids,
      deviceId: "Studio mini",
    });
    expect([...f.raised.keys()]).toEqual([cardId]);
    await f.changes.apply(f.arg(cardId));
    expect(f.changed).toEqual(f.ids.map((id) => ["inf:devices:runs-on", id, "mini-1"]));
  });

  it("lists every project on one card and applies them all on one click", async () => {
    const f = fleet();
    // The first project was already asked about on its own: the shared card takes its place.
    await f.offer("project-settings", { repoId: f.ids[0], changes: { autonomy: true } });
    const { cardId } = await f.offer("project-settings", {
      repoIds: f.ids,
      changes: { autonomy: true },
    });
    expect([...f.raised.keys()]).toEqual([cardId]);
    const body = f.raised.get(cardId ?? "")?.body ?? "";
    for (const { name } of f.projects)
      expect(body).toMatch(new RegExp(`<tr><th>${name}</th><td>Ask before merging</td>`));
    expect(f.changed).toEqual([]);
    await f.changes.apply(f.arg(cardId));
    expect(f.changed.map(([, id, patch]) => [id, patch])).toEqual(
      f.ids.map((id) => [id, { autonomy: true }]),
    );
    expect(f.told).toEqual([
      { kind: "project-change", outcome: "applied", title: "Change website and 2 more?" },
    ]);
  });

  it("names a changed or refused project and still applies the rest", async () => {
    const f = fleet();
    const { cardId } = await f.offer("project-runs-on", { repoIds: f.ids, deviceId: "mini-1" });
    f.projects[0] = { ...(f.projects[0] as RepoView), rigor: "reviewed" };
    f.refused.add("repo-api");
    await f.changes.apply(f.arg(cardId));
    expect(f.changed).toEqual([["inf:devices:runs-on", "repo-docs", "mini-1"]]);
    const note = [...f.raised.values()].find((card) => card.id.includes("-skipped-"));
    expect(note?.actions).toEqual([]);
    expect(note?.body).toMatch(/<th>website<\/th><td[^>]*>It changed after the card was written</);
    expect(note?.body).toContain("<th>api</th><td>That computer is gone.</td>");
    expect(f.told).toMatchObject([
      { outcome: "applied", reason: expect.stringContaining("api: That computer is gone.") },
    ]);
  });

  it("changes nothing on Not now, and keeps where projects live one at a time", async () => {
    const f = fleet();
    const { cardId } = await f.offer("project-settings", {
      repoIds: f.ids,
      changes: { rigor: "reviewed" },
    });
    f.changes.decline(f.arg(cardId, 1));
    await f.changes.apply(f.arg(cardId));
    expect(f.changed).toEqual([]);
    expect(f.told).toMatchObject([{ outcome: "not-now" }]);
    for (const changes of [
      { origin: null },
      { path: "/elsewhere" },
      { contributionDestination: "fork" },
    ])
      await expect(f.offer("project-settings", { repoIds: f.ids, changes })).rejects.toThrow(
        "one project at a time",
      );
  });
});
