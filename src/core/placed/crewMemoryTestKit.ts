import type { CrewGroups, CrewProgram } from "../crewGroups";
import { CrewMemory } from "./crewMemory";

/**
 * The crew's memory watch over files kept in memory, laid out as a disposable
 * Ubuntu 24.04 VM (systemd 255) lays out the crew's cgroups, with a clock and
 * the events it keeps. Each test writes the files' contents itself.
 */

export const CREW =
  "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/infinitary.slice/infinitary-crew.slice";

export const groups: Extract<CrewGroups, { kind: "on" }> = {
  kind: "on",
  crewFolder: CREW,
  systemdRun: "/usr/bin/systemd-run",
  runtimeDir: "/run/user/1000",
  oomPolicy: true,
  expandOption: true,
  totalBytes: 3_031_814_144,
  reserveBytes: 1_610_612_736,
  ceilingBytes: 1_421_201_408,
  highBytes: 1_279_081_267,
  swapMaxBytes: 177_650_176,
};

/** What a cgroup's memory.events counts besides `high`. */
type Counted = { kills: number; max: number };

// i18n-exempt: a cgroup memory.events file as the kernel writes it
export const events = (high: number, { kills = 0, max = 0 }: Partial<Counted> = {}) =>
  `low 0\nhigh ${high}\nmax ${max}\noom ${kills}\noom_kill ${kills}\noom_group_kill 0\nsock_throttled 0\n`;

// i18n-exempt: a cgroup memory.pressure file as the kernel writes it
export const pressure = (avg10: string, total: number) =>
  `some avg10=${avg10} avg60=10.30 avg300=2.25 total=${total}\nfull avg10=${avg10} avg60=10.30 avg300=2.25 total=${total}\n`;

/** The units systemd-oomd stopped, and the ceiling of the computer watched. */
type WatchOn = { oomd: string[]; ceilingBytes: number };

export function watchCrewFiles(
  programs: CrewProgram[],
  { oomd = [], ceilingBytes = groups.ceilingBytes }: Partial<WatchOn> = {},
) {
  const files = new Map<string, string>();
  const clock = { now: 1_000_000 };
  const kept: unknown[] = [];
  const asked: string[][] = [];
  const memory = new CrewMemory({
    files: {
      read: (path) => files.get(path),
      folders: (path) =>
        path === CREW
          ? [
              ...new Set(
                [...files.keys()].map((file) => file.slice(CREW.length + 1).split("/")[0]),
              ),
            ].filter((name): name is string => name?.endsWith(".slice") === true)
          : [],
    },
    now: () => clock.now,
    run: "lab",
    programs: () => programs,
    forget: () => {},
    groups: () => ({ ...groups, ceilingBytes }),
    refresh: () => {},
    oomdStopped: async (units) => {
      asked.push(units);
      return units.filter((unit) => oomd.includes(unit));
    },
    onEvent: (event) => kept.push(event),
  });
  return { memory, files, clock, kept, asked };
}
