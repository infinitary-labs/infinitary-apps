import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type EffectivePolicy, NO_POLICY } from "@shared/managedPolicy";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { keepOrdered, PersonalCopy, type PersonalKeep } from "../helper/personalCopy";
import { HomePersonalSet } from "../session/homePersonalSet";
import { PERSONAL_SOURCES, PERSONAL_SYNC, PersonalSync } from "./personalSync";

const WORK = "a".repeat(64);
const OTHER = "b".repeat(64);

function folderWith(rule: string): HomePersonalSet {
  const home = scratchDir("infinitary-sources-home-");
  const path = join(home, "AGENTS.md");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${rule}\n`);
  let saved: { version: string; since: number } | undefined;
  return new HomePersonalSet({
    enabled: () => true,
    saved: { get: () => saved, set: (seen) => (saved = seen) },
    now: () => 7,
    home,
  });
}

function computer(changes: string[]) {
  const dir = scratchDir("infinitary-sources-computer-");
  const copy = new PersonalCopy(join(dir, "personal"), join(dir, "personal-sources"));
  const asked: (string | undefined)[] = [];
  return { dir, copy, asked, changes };
}

function syncing(
  computers: Record<string, ReturnType<typeof computer>>,
  sets: {
    home: HomePersonalSet;
    sources: Record<string, HomePersonalSet>;
    use: Record<string, string[]>;
  },
  policy: (id: string) => EffectivePolicy = () => NO_POLICY,
) {
  return new PersonalSync({
    devices: {
      inReach: () => true,
      version: (id) => ({
        contract: "16.0.0",
        takesWork: true,
        changes: computers[id]?.changes ?? [],
      }),
      ask: (async (id: string, _channel: string, [set]: [PersonalKeep]) => {
        computers[id]?.asked.push(set.source);
        return keepOrdered(computers[id]?.copy, [set]);
      }) as never,
    },
    personal: {
      enabled: () => sets.home.enabled(),
      current: (plugins, hooks) => sets.home.current(plugins, hooks),
      read: (plugins, hooks) => sets.home.read(plugins, hooks),
      onChange: () => () => {},
      sources: {
        keysFor: (id) => sets.use[id] ?? [],
        of: (key) => sets.sources[key] as HomePersonalSet,
      },
    },
    policy,
    log: (line) => {
      throw new Error(line);
    },
  });
}

describe("the home's sets for each source, sent to the computers that use them", () => {
  it("sends each computer the home's set and the sets of its own sources, once", async () => {
    const computers = {
      first: computer([PERSONAL_SYNC, PERSONAL_SOURCES]),
      second: computer([PERSONAL_SYNC, PERSONAL_SOURCES]),
    };
    const sets = {
      home: folderWith("The home's rule."),
      sources: { [WORK]: folderWith("The work rule."), [OTHER]: folderWith("The other rule.") },
      use: { first: [WORK], second: [WORK, OTHER] },
    };
    const sync = syncing(computers, sets);
    for (const id of ["first", "second"] as const) {
      sync.heard(id, undefined);
      await sync.bring(id);
      await sync.bring(id);
    }
    expect(computers.first.asked).toEqual([undefined, WORK]);
    expect(computers.second.asked).toEqual([undefined, WORK, OTHER]);
    expect(Object.keys(computers.first.copy.sources())).toEqual([WORK]);
    expect(Object.keys(computers.second.copy.sources()).sort()).toEqual([WORK, OTHER]);
    expect(computers.first.copy.sources()[WORK]?.version).toBe(
      (await sets.sources[WORK]?.current())?.version.version,
    );
    expect(computers.first.copy.held()?.version).toBe((await sets.home.current()).version.version);
  });

  it("sends only the home's set to a computer that lists the sources change when the home offers no source", async () => {
    const computers = { first: computer([PERSONAL_SYNC, PERSONAL_SOURCES]) };
    const home = folderWith("The home's rule.");
    const sync = new PersonalSync({
      devices: {
        inReach: () => true,
        version: () => ({
          contract: "16.0.0",
          takesWork: true,
          changes: [PERSONAL_SYNC, PERSONAL_SOURCES],
        }),
        ask: (async (_id: string, _channel: string, [set]: [PersonalKeep]) => {
          computers.first.asked.push(set.source);
          return keepOrdered(computers.first.copy, [set]);
        }) as never,
      },
      personal: home,
      log: (line) => {
        throw new Error(line);
      },
    });
    sync.heard("first", undefined);
    await sync.bring("first");
    expect(computers.first.asked).toEqual([undefined]);
    expect(computers.first.copy.sources()).toEqual({});
  });

  it("sends a computer that does not list the sources change the home's set alone", async () => {
    const computers = { old: computer([PERSONAL_SYNC]) };
    const sets = {
      home: folderWith("The home's rule."),
      sources: { [WORK]: folderWith("The work rule.") },
      use: { old: [WORK] },
    };
    const sync = syncing(computers, sets);
    sync.heard("old", undefined);
    await sync.bring("old");
    expect(computers.old.asked).toEqual([undefined]);
    expect(computers.old.copy.sources()).toEqual({});
  });

  it("sends a source set again when the computer reports a set it no longer keeps", async () => {
    const computers = { first: computer([PERSONAL_SYNC, PERSONAL_SOURCES]) };
    const sets = {
      home: folderWith("The home's rule."),
      sources: { [WORK]: folderWith("The work rule.") },
      use: { first: [WORK] },
    };
    const sync = syncing(computers, sets);
    sync.heard("first", undefined);
    await sync.bring("first");
    sync.heard("first", computers.first.copy.held(), {});
    await sync.bring("first");
    expect(computers.first.asked).toEqual([undefined, WORK, WORK]);
  });

  it("sends nothing under the computer's disablePersonalResources policy", async () => {
    const computers = { first: computer([PERSONAL_SYNC, PERSONAL_SOURCES]) };
    const sets = {
      home: folderWith("The home's rule."),
      sources: { [WORK]: folderWith("The work rule.") },
      use: { first: [WORK] },
    };
    const sync = syncing(computers, sets, () => ({ ...NO_POLICY, disablePersonalResources: true }));
    sync.heard("first", undefined);
    await sync.bring("first");
    expect(computers.first.asked).toEqual([]);
  });
});

describe("a computer keeping the sets for each source", () => {
  it("refuses a source set whose files do not give the version the home named", async () => {
    const { copy } = computer([]);
    const set = await folderWith("The work rule.").read();
    await expect(
      keepOrdered(copy, [
        {
          source: WORK,
          version: "c".repeat(64),
          since: 1,
          files: set.files.map((file) => ({
            path: file.path,
            data: file.data.toString("base64"),
          })),
        },
      ]),
    ).rejects.toThrow("another fingerprint");
    expect(copy.sources()).toEqual({});
  });

  it("removes every source set with the home's when its own policy turns personal resources off", async () => {
    const { dir, copy } = computer([]);
    const set = await folderWith("The work rule.").read();
    await keepOrdered(copy, [
      {
        source: WORK,
        version: set.version.version,
        since: 1,
        files: set.files.map((file) => ({ path: file.path, data: file.data.toString("base64") })),
      },
    ]);
    expect(readdirSync(join(dir, "personal-sources"))).toEqual([WORK]);
    await expect(
      keepOrdered(copy, [{ version: "c".repeat(64), since: 1, files: [] }], true),
    ).rejects.toThrow("administrator");
    expect(() => readdirSync(join(dir, "personal-sources"))).toThrow();
  });

  it("keeps a computer that has no sources folder to the home's set", () => {
    const copy = new PersonalCopy(scratchDir("infinitary-sources-plain-"));
    expect(copy.sources()).toEqual({});
    expect(() => copy.source(WORK)).toThrow("only the home's set");
  });
});
