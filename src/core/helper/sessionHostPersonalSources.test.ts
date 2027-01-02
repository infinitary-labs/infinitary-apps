import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  api,
  model,
  placed,
  sessionHostHooks,
  TASK,
} from "../../../tests/helpers/sessionHostWorld";
import { PersonalSync } from "../placed/personalSync";
import { HomePersonalSet } from "../session/homePersonalSet";
import { personalFingerprintOf } from "../session/personalSet";

sessionHostHooks();

afterEach(() => vi.unstubAllEnvs());

const WORK_SOURCE = "a".repeat(64);
const SYNC = ["personal-sync", "personal-sources"];

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function folderWith(rule: string, skill: string): string {
  const home = scratchDir("infinitary-personal-source-");
  put(join(home, "AGENTS.md"), `${rule}\n`);
  put(
    join(home, ".agents", "skills", skill, "SKILL.md"),
    `---\nname: ${skill}\ndescription: The ${skill} skill.\n---\nFollow ${skill}.\n`,
  );
  return home;
}

function setOver(home: string): HomePersonalSet {
  let saved: { version: string; since: number } | undefined;
  return new HomePersonalSet({
    enabled: () => true,
    saved: { get: () => saved, set: (seen) => (saved = seen) },
    now: () => 7,
    home,
  });
}

async function servedOn(at: Awaited<ReturnType<typeof placed>>, turn: number): Promise<string> {
  model([{ text: "Done." }]);
  await at.order("inf:session:prompt", [{ orderId: `rows:${turn}`, task: TASK, text: "Go." }]);
  await at.ended(turn);
  return JSON.stringify(api.requests.at(-1)?.body?.system ?? "");
}

describe("a personal set for each source on a computer that runs work", () => {
  it("keeps the home's set and a source's set apart and serves a conversation the one of its source", async () => {
    vi.stubEnv("HOME", scratchDir("infinitary-personal-computer-"));
    const at = await placed({ homeChanges: SYNC, personal: true });
    const homeSet = setOver(folderWith("The home's rule.", "home-rivets"));
    const sourceSet = setOver(folderWith("The work folder's rule.", "work-rivets"));
    const sync = new PersonalSync({
      devices: {
        ask: async (_device, channel, args) => at.order(channel as "inf:session:personal", args),
        inReach: () => true,
        version: () => ({ contract: PROTOCOL_VERSION, takesWork: true, changes: SYNC }),
      },
      personal: {
        enabled: () => homeSet.enabled(),
        current: (plugins, hooks) => homeSet.current(plugins, hooks),
        read: (plugins, hooks) => homeSet.read(plugins, hooks),
        onChange: () => () => {},
        sources: { keysFor: () => [WORK_SOURCE], of: () => sourceSet },
      },
      log: () => {},
    });

    const first = await at.order("inf:session:roster", []);
    sync.heard(at.deviceId, first.personal, first.personalSources);
    await sync.bring(at.deviceId);

    const roster = await at.order("inf:session:roster", []);
    const homeVersion = (await homeSet.current()).version;
    const sourceVersion = (await sourceSet.current()).version;
    expect(roster.personal).toEqual(homeVersion);
    expect(roster.personalSources).toEqual({ [WORK_SOURCE]: sourceVersion });
    expect(homeVersion.version).not.toBe(sourceVersion.version);
    expect(personalFingerprintOf(join(at.dataDir, "personal", "current"))).toBe(
      homeVersion.version,
    );
    expect(
      personalFingerprintOf(join(at.dataDir, "personal-sources", WORK_SOURCE, "current")),
    ).toBe(sourceVersion.version);

    await at.order("inf:session:open", [
      {
        orderId: `open:${TASK}:1`,
        task: TASK,
        spec: { ...at.spec, personalResources: true, personalSource: WORK_SOURCE },
      },
    ]);
    const system = await servedOn(at, 1);
    expect(system).toContain("The work folder's rule.");
    expect(system).toContain("<name>work-rivets</name>");
    expect(system).not.toContain("The home's rule.");
    expect(system).not.toContain("home-rivets");
  });

  it("serves the home's set to a conversation that names no source", async () => {
    vi.stubEnv("HOME", scratchDir("infinitary-personal-computer-"));
    const at = await placed({ homeChanges: SYNC, personal: true });
    for (const [source, rule] of [
      [undefined, "The home's rule."],
      [WORK_SOURCE, "The work folder's rule."],
    ] as const) {
      const { version, files } = await setOver(folderWith(rule, "any-skill")).read();
      await at.order("inf:session:personal", [
        {
          ...(source ? { source } : {}),
          version: version.version,
          since: version.since,
          files: files.map((file) => ({ path: file.path, data: file.data.toString("base64") })),
        },
      ]);
    }
    await at.order("inf:session:open", [
      { orderId: `open:${TASK}:1`, task: TASK, spec: { ...at.spec, personalResources: true } },
    ]);
    const system = await servedOn(at, 1);
    expect(system).toContain("The home's rule.");
    expect(system).not.toContain("The work folder's rule.");
  });

  it("serves a home that does not list personal-sources its own set even when an order names a source", async () => {
    vi.stubEnv("HOME", scratchDir("infinitary-personal-computer-"));
    const at = await placed({ homeChanges: ["personal-sync"], personal: true });
    for (const [source, rule] of [
      [undefined, "The home's rule."],
      [WORK_SOURCE, "The work folder's rule."],
    ] as const) {
      const { version, files } = await setOver(folderWith(rule, "any-skill")).read();
      await at.order("inf:session:personal", [
        {
          ...(source ? { source } : {}),
          version: version.version,
          since: version.since,
          files: files.map((file) => ({ path: file.path, data: file.data.toString("base64") })),
        },
      ]);
    }
    await at.order("inf:session:open", [
      {
        orderId: `open:${TASK}:1`,
        task: TASK,
        spec: { ...at.spec, personalResources: true, personalSource: WORK_SOURCE },
      },
    ]);
    const system = await servedOn(at, 1);
    expect(system).toContain("The home's rule.");
    expect(system).not.toContain("The work folder's rule.");
  });
});
