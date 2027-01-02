import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { keepOrdered, PersonalCopy, type PersonalKeep } from "../helper/personalCopy";
import { appPathsFor } from "../paths";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { homePersonalSetOver } from "../session/homePersonalSet";
import { TaskService } from "../tasks/taskService";
import { startHomePlacedSessions } from "./homePlacedSessions";
import { PERSONAL_SOURCES, PERSONAL_SYNC } from "./personalSync";
import { WorkDevices } from "./workDevices";

const THERE = "work-computer";

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

describe("the personal set the home's placed sessions send", () => {
  it("sends a computer that lists the sources change the home's set alone, whatever Claude Code folders lie beside it", async () => {
    const home = scratchDir("infinitary-wiring-home-");
    put(join(home, "AGENTS.md"), "The home's rule.\n");
    put(join(home, ".claude-work", "CLAUDE.md"), "The work folder's rule.\n");
    put(join(home, ".claude-work", "skills", "work-rivets", "SKILL.md"), "Follow work-rivets.\n");
    const there = scratchDir("infinitary-wiring-computer-");
    const copy = new PersonalCopy(join(there, "personal"), join(there, "personal-sources"));
    const sent: (string | undefined)[] = [];
    const paths = appPathsFor(scratchDir("infinitary-wiring-paths-"));

    const devices = new WorkDevices();
    let contact: (heard: { deviceId: string; contact: "in-reach" | "gone" }) => void = () => {};
    let version: (deviceId: string, heard: unknown) => void = () => {};
    devices.attach({
      ask: async (_deviceId, channel, args) => {
        if (channel === "inf:session:roster")
          return { tasksDir: join(paths.userData, "there", "tasks"), tasks: [] };
        if (channel !== "inf:session:personal") return new Promise(() => {});
        const [set] = args as [PersonalKeep];
        sent.push(set.source);
        return keepOrdered(copy, [set]);
      },
      onWorkDevice: (listener) => {
        contact = listener;
        return () => {};
      },
      onWorkVersion: (listener) => {
        version = listener as typeof version;
        return () => {};
      },
      onViewDevice: () => () => {},
    });
    let saved: { version: string; since: number } | undefined;
    const homePersonalSet = homePersonalSetOver(
      {
        getPersonalResourcesEnabled: () => true,
        getPersonalVersion: () => saved,
        setPersonalVersion: (seen) => {
          saved = seen;
        },
      },
      { now: () => 7, home, plugins: async () => undefined, log: () => {} },
    );

    const sessions = startHomePlacedSessions({
      tasks: new TaskService({ db: freshDatabase(), now: () => Date.now() }),
      paths,
      beforeAct: (async () => {}) as never,
      onDisk: (() => {}) as never,
      homeDevices: {
        work: devices,
        pairing: { list: () => [], onThisMac: () => false, knowsComputers: () => true },
        signIns: { signInsOf: () => [], lastSaid: () => null, refresh: async () => {} },
        sshConnections: { state: () => undefined },
        reachOf: () => undefined,
        updatingOf: () => false,
      } as never,
      browsers: () => undefined,
      copyReturnedRecord: (async () => {}) as never,
      sessionFactories: { pi: { controlProfile: PI_CONTROL_PROFILE } } as never,
      repos: { get: () => undefined, list: () => [] },
      workspace: {
        ensureDefaultRepo: async () => "/nowhere",
        dispatchBase: async () => {},
      } as never,
      folderMissing: () => "",
      quotaCatalogModels: () => [],
      scheduleWorkPresentation: () => {},
      broadcastEvent: () => {},
      now: () => Date.now(),
      homePersonalSet,
      selectors: () => ({}) as never,
    });
    version(THERE, {
      contract: "16.0.0",
      takesWork: true,
      changes: [PERSONAL_SYNC, PERSONAL_SOURCES],
    });
    contact({ deviceId: THERE, contact: "in-reach" });
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    await sessions.bringPersonal();

    expect(sent).toEqual([undefined]);
    expect(copy.sources()).toEqual({});
    expect(copy.held()?.files).toBeGreaterThan(0);
  });
});
