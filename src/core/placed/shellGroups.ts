import { hostPlatform } from "../platform";
import { TaskService } from "../tasks/taskService";
import { loadGroupExists } from "./loadGroup";
import { crewShellGroupOf } from "./loopbackCaller";
import { descendsFrom, type ProcessReading, readProcesses } from "./processResources";
import { type WindowsJobs, windowsJobs } from "./windowsProcesses";

/**
 * A crewmate shell's own process group (docs/axi-commands.md, "Never the
 * crew's"): whose task it is, whether the shell that leads it has ended, the
 * leader's birth stamp when the app read it (`claimShellGroup`), which a
 * program that later took the group's number does not share, and the ids of
 * the stops its commands registered and have not dropped (`keepStoppedGroup`).
 */
export type ShellGroup = { owner: string; shellEnded: boolean; started?: string; stops?: string[] };

/** How often each kept shell group is checked for still existing (`ShellGroups`). */
const SHELL_GROUP_CHECK_MS = 5_000;

/**
 * The process groups crewmate shells started in, each kept after its shell
 * ends until its task closes (`forgetClosed`, `forget`, `take`) or the group is gone: a
 * program the shell left running, with `&` or nohup, is still in its group. A
 * program that starts a group of its own, as setsid and tmux do, is not. A
 * close that hands a group's stop to the task carrying the work on gives
 * that task the group too (`handOn`).
 *
 * It is kept apart from `ProcessRoots.addGroup`, whose groups end with the run
 * that declared them and decide whose processor, memory and leftover programs
 * a program counts as: a group kept here until its task closes changes neither.
 */
export class ShellGroups {
  private readonly groups = new Map<number, ShellGroup>();
  private readonly owners = new Map<string, Set<number>>();
  private readonly listeners = new Set<(group: number, shell: ShellGroup | null) => void>();
  private checking: NodeJS.Timeout | undefined;

  /**
   * `open` says whether an owner's task is still open; absent, every owner's
   * is. `checkMs` is how often each kept group is checked for still existing.
   */
  constructor(
    private readonly open: (owner: string) => boolean = () => true,
    private readonly checkMs = SHELL_GROUP_CHECK_MS,
  ) {}

  /** A shell started leading `group` for `owner`, born at `started` when known; the answer marks its end. */
  add(group: number, owner: string, started?: string): () => void {
    const shell: ShellGroup = { owner, shellEnded: false, ...(started ? { started } : {}) };
    this.keep(group, shell);
    return () => {
      shell.shellEnded = true;
    };
  }

  /**
   * A closed task's group goes on with the stop the task that carries its
   * work on took (`sweepLeftovers`): `shell.owner`, that task, keeps it from
   * now on, as if its own command had registered the stop.
   */
  handOn(group: number, shell: ShellGroup): void {
    this.keep(group, { ...shell });
  }

  private keep(group: number, shell: ShellGroup): void {
    // The system gives a number to a new group only once the old one is empty;
    // on Windows the app makes no job under a number whose old job still holds a program.
    const before = this.groups.get(group);
    if (before) this.owners.get(before.owner)?.delete(group);
    this.groups.set(group, shell);
    const owned = this.owners.get(shell.owner) ?? new Set<number>();
    owned.add(group);
    this.owners.set(shell.owner, owned);
    if (!this.checking) {
      this.checking = setInterval(() => this.forgetGone(), this.checkMs);
      this.checking.unref();
    }
    this.say(group);
  }

  /** Hears every group there is, each new one, and each one forgotten (null). */
  follow(listener: (group: number, shell: ShellGroup | null) => void): () => void {
    this.listeners.add(listener);
    for (const [group, shell] of this.groups) listener(group, shell);
    return () => this.listeners.delete(listener);
  }

  private say(group: number): void {
    const shell = this.groups.get(group) ?? null;
    for (const listener of [...this.listeners]) listener(group, shell);
  }

  of(group: number): ShellGroup | undefined {
    const shell = this.groups.get(group);
    return shell && this.open(shell.owner) ? { ...shell } : undefined;
  }

  /** A command in `group` registered stop `id`; a group the system numbered anew starts without one (`add`). */
  markStop(group: number, id: string): void {
    const shell = this.groups.get(group);
    // Replaced, never pushed to: `of` and `take` hand out shallow copies.
    if (shell) shell.stops = [...(shell.stops ?? []), id];
  }

  /** `owner` dropped its stop `id`, so the group it was registered from no longer holds it. */
  dropStop(owner: string, id: string): void {
    for (const group of this.owners.get(owner) ?? []) {
      const shell = this.groups.get(group);
      const stops = shell?.stops?.filter((stop) => stop !== id);
      if (!shell || !stops) continue;
      if (stops.length > 0) shell.stops = stops;
      else delete shell.stops;
    }
  }

  /**
   * The owner's groups, closed or not, which it forgets: its close's sweep
   * ends what is still running in them, or hands a group whose stop it
   * handed on to the task that carries the work on (`handOn`,
   * docs/leftover-programs.md).
   */
  take(owner: string): Map<number, ShellGroup> {
    const taken = new Map<number, ShellGroup>();
    const owned = this.owners.get(owner) ?? [];
    this.owners.delete(owner);
    for (const group of owned) {
      const shell = this.groups.get(group);
      if (shell) taken.set(group, { ...shell });
      this.groups.delete(group);
      this.say(group);
    }
    return taken;
  }

  /**
   * An emptied group never refills, and the system may give its number to
   * anyone's new group, whose programs would count as the crew's once that
   * group's own leader ends (`inCrewShell`). A Mac and Linux give a number
   * out again only after cycling through the others, so a check every few
   * seconds forgets the old group first.
   */
  private forgetGone(): void {
    for (const [group, shell] of this.groups) {
      if (loadGroupExists(group)) continue;
      this.groups.delete(group);
      this.owners.get(shell.owner)?.delete(group);
      this.say(group);
    }
    if (this.groups.size > 0) return;
    clearInterval(this.checking);
    this.checking = undefined;
  }

  forgetClosed(owners: Iterable<string>): void {
    for (const owner of owners) if (!this.open(owner)) this.forget(owner);
  }

  /** The owner's task closed; opened again, it does not get these groups back. */
  forget(owner: string): void {
    this.take(owner);
  }
}

/**
 * The home's shell groups, each the crew's while its task is open. A closed
 * task's are kept until its close's sweep takes them (`take`), which begins
 * after the record closes; a removed task's are forgotten at once.
 */
export function shellGroupsOf(tasks: Pick<TaskService, "get" | "onChange">): ShellGroups {
  const groups = new ShellGroups((owner) => {
    const record = tasks.get(owner);
    return record !== undefined && !TaskService.isClosed(record);
  });
  tasks.onChange(({ removed }) => groups.forgetClosed(removed));
  return groups;
}

/**
 * A crewmate's shell told the task channel its process number
 * (`resources/axi-bin/infinitary-crew-shell`, which Claude's client and the
 * Windows `.cmd` task command launchers run through): keep its shell's group
 * for `owner`. The client starts
 * each command's shell leading a process group of its own, and the shell
 * runs the program as itself, or, when it does not replace itself, as its
 * child; so the group kept is the one the program or its parent leads.
 * The client also runs its servers and hooks through the program, inside
 * the client's group, which neither they nor the client leads, so none of
 * those is kept.
 * The leader must be a program this app started, directly or through
 * programs it started (`appPid`), never the app itself, so no program can
 * name another's group; its birth stamp is kept with it, since the app
 * never hears that shell end.
 * Windows starts no group for the shell, so there the program itself, once
 * the app has checked it started it, leads a job the app makes, which
 * everything the command starts is in.
 */
export async function claimShellGroup(
  groups: Pick<ShellGroups, "add">,
  owner: string,
  pid: number,
  options: {
    appPid?: number;
    read?: () => Promise<ProcessReading[] | null>;
    platform?: NodeJS.Platform;
    jobs?: Pick<WindowsJobs, "lead">;
  } = {},
): Promise<boolean> {
  const rows = await (options.read ?? readProcesses)();
  if (!rows) return false;
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const row = byPid.get(pid);
  if (!row || row.exited) return false;
  if ((options.platform ?? hostPlatform()) === "win32") {
    if (descendsFrom(pid, options.appPid ?? process.pid, byPid) !== true) return false;
    // Inside the crew job, under the crew's memory ceiling (./windowsCrew.ts).
    const started = (options.jobs ?? windowsJobs).lead(pid, row.started, { owner });
    if (!started) return false;
    groups.add(pid, owner, started);
    return true;
  }
  const leader = row.group === pid ? row : byPid.get(row.parent);
  if (!leader || leader.exited || leader.pid !== row.group || leader.group !== leader.pid)
    return false;
  if (!leader.started) return false;
  if (descendsFrom(leader.pid, options.appPid ?? process.pid, byPid) !== true) return false;
  groups.add(leader.pid, owner, leader.started);
  return true;
}

/**
 * A crewmate's command registered stop `id` (`infinitary-stops-axi add`) from
 * the program `pid`, which the launcher names: the group of `owner`'s that
 * program is in keeps what it holds through a waiting crewmate's let-go
 * while that stop stays registered, since the crewmate meant to keep it and
 * the close runs its stop (docs/leftover-programs.md). A number naming a
 * program gone, in no group the app keeps or in another task's marks nothing.
 */
export async function keepStoppedGroup(
  groups: Pick<ShellGroups, "of" | "markStop">,
  owner: string,
  pid: number,
  id: string,
  read: () => Promise<ProcessReading[] | null> = readProcesses,
): Promise<boolean> {
  const rows = await read();
  if (!rows) return false;
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const row = byPid.get(pid);
  if (!row || row.exited) return false;
  const found = crewShellGroupOf(row, byPid, (group) => {
    const shell = groups.of(group);
    return shell?.owner === owner ? shell : undefined;
  });
  if (!found) return false;
  groups.markStop(found.group, id);
  return true;
}
