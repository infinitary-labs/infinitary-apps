import { hostPlatform } from "../platform";
import { TaskService } from "../tasks/taskService";
import { descendsFrom, type ProcessReading, readProcesses } from "./processResources";
import { type WindowsJobs, windowsJobs } from "./windowsProcesses";

/**
 * A crewmate shell's own process group (docs/axi-commands.md, "Never the
 * crew's"): whose task it is, whether the shell that leads it has ended, and
 * the leader's birth stamp when the app read it (`claimShellGroup`), which a
 * program that later took the group's number does not share.
 */
export type ShellGroup = { owner: string; shellEnded: boolean; started?: string };

/**
 * The process groups crewmate shells started in, each kept after its shell
 * ends until its task closes (`forgetClosed`, `forget`, `take`) or a reading finds it
 * empty (`forgetEmpty`): a program the shell left running, with `&` or nohup,
 * is still in its group. A program that starts a group of its own, as setsid
 * and tmux do, is not.
 *
 * It is kept apart from `ProcessRoots.addGroup`, whose groups end with the run
 * that declared them and decide whose processor, memory and leftover programs
 * a program counts as: a group kept here until its task closes changes neither.
 */
export class ShellGroups {
  private readonly groups = new Map<number, { shell: ShellGroup; added: number }>();
  private readonly owners = new Map<string, Set<number>>();
  private readonly listeners = new Set<(group: number, shell: ShellGroup | null) => void>();
  private adds = 0;

  /** `open` says whether an owner's task is still open; absent, every owner's is. */
  constructor(private readonly open: (owner: string) => boolean = () => true) {}

  /** A shell started leading `group` for `owner`, born at `started` when known; the answer marks its end. */
  add(group: number, owner: string, started?: string): () => void {
    // The system gives a number to a new group only once the old one is empty;
    // on Windows the app makes no job under a number whose old job still holds a program.
    const before = this.groups.get(group);
    if (before) this.owners.get(before.shell.owner)?.delete(group);
    const shell: ShellGroup = { owner, shellEnded: false, ...(started ? { started } : {}) };
    this.groups.set(group, { shell, added: ++this.adds });
    const owned = this.owners.get(owner) ?? new Set<number>();
    owned.add(group);
    this.owners.set(owner, owned);
    this.say(group);
    return () => {
      shell.shellEnded = true;
    };
  }

  /** Hears every group there is, each new one, and each one forgotten (null). */
  follow(listener: (group: number, shell: ShellGroup | null) => void): () => void {
    this.listeners.add(listener);
    for (const [group, { shell }] of this.groups) listener(group, shell);
    return () => this.listeners.delete(listener);
  }

  private say(group: number): void {
    const shell = this.groups.get(group)?.shell ?? null;
    for (const listener of [...this.listeners]) listener(group, shell);
  }

  of(group: number): ShellGroup | undefined {
    const kept = this.groups.get(group);
    return kept && this.open(kept.shell.owner) ? { ...kept.shell } : undefined;
  }

  /** Taken before a process reading, so `forgetEmpty` judges only the groups that reading could see. */
  mark(): number {
    return this.adds;
  }

  /**
   * Forgets each group added by `since` that `rows`, a reading taken after
   * that mark, finds no living program in. An emptied group never refills,
   * and the system may give its number to anyone's new group, whose programs
   * would count as the crew's once that group's own leader ends
   * (`inCrewShell`). A group added since may have started after the reading
   * did, so it stays.
   */
  forgetEmpty(rows: readonly ProcessReading[], since: number): void {
    const living = new Set(rows.filter((row) => !row.exited).map((row) => row.group));
    for (const [group, { shell, added }] of this.groups) {
      if (added > since || living.has(group)) continue;
      this.groups.delete(group);
      this.owners.get(shell.owner)?.delete(group);
      this.say(group);
    }
  }

  /**
   * The owner's groups, closed or not, which it forgets: its close's sweep
   * ends what is still running in them (docs/leftover-programs.md).
   */
  take(owner: string): Map<number, ShellGroup> {
    const taken = new Map<number, ShellGroup>();
    const owned = this.owners.get(owner) ?? [];
    this.owners.delete(owner);
    for (const group of owned) {
      const kept = this.groups.get(group);
      if (kept) taken.set(group, { ...kept.shell });
      this.groups.delete(group);
      this.say(group);
    }
    return taken;
  }

  forgetClosed(owners: Iterable<string>): void {
    for (const owner of owners) if (!this.open(owner)) this.forget(owner);
  }

  /** The owner's task closed; opened again, it does not get these groups back. */
  forget(owner: string): void {
    this.take(owner);
  }
}

/** What a crewmate shell's claim keeps its group in and forgets emptied groups from (`claimShellGroup`). */
export type ShellClaims = Pick<ShellGroups, "add" | "mark" | "forgetEmpty">;

/** Forgets the groups a fresh reading finds empty (`ShellGroups.forgetEmpty`); an unreadable table forgets none. */
export async function forgetEmptyGroups(
  groups: Pick<ShellGroups, "mark" | "forgetEmpty">,
  read: () => Promise<ProcessReading[] | null> = readProcesses,
): Promise<void> {
  const since = groups.mark();
  const rows = await read();
  if (rows) groups.forgetEmpty(rows, since);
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
 * The same reading forgets every kept group it finds empty, whoever's.
 */
export async function claimShellGroup(
  groups: ShellClaims,
  owner: string,
  pid: number,
  options: {
    appPid?: number;
    read?: () => Promise<ProcessReading[] | null>;
    platform?: NodeJS.Platform;
    jobs?: Pick<WindowsJobs, "lead">;
  } = {},
): Promise<boolean> {
  const since = groups.mark();
  const rows = await (options.read ?? readProcesses)();
  if (!rows) return false;
  groups.forgetEmpty(rows, since);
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
