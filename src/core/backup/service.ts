import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  BackupAnswer,
  BackupAttach,
  BackupInstalls,
  BackupRepositories,
  BackupRestore,
  BackupView,
} from "@shared/backup";
import { withoutSignIns } from "@shared/forge";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { background } from "../background";
import type { ShareGitHub } from "../listings/shareGitHub";
import { appManagedPaths } from "../personal/workspace";
import { excludePaths, untrackPaths } from "../personal/workspaceExclude";
import {
  type InstallKind,
  installBranch,
  machineSegment,
  machineTag,
  newInstallId,
} from "./branch";
import { classifyFailure, requestFailure } from "./failure";
import { mainCommit, pushCommit, rootCommit } from "./push";
import type { BackupRecord, BackupRecordFile } from "./record";
import {
  BackupRefusal,
  BackupWaiting,
  githubName,
  isFolder,
  plainAddress,
  type ResolvedRepository,
  refusePassword,
} from "./repository";
import { listInstalls, restorePanels } from "./restore";

/** About ten minutes after a commit the workspace's main goes to the repository. */
export const BACKUP_DELAY_MS = 10 * 60 * 1000;

// i18n-exempt: the name a new repository gets on GitHub
export const DEFAULT_REPOSITORY_NAME = "infinitary-panels-backup";

export type PanelsBackupOptions = {
  workspaceDir: string;
  record: BackupRecordFile;
  kind: InstallKind;
  computerName: () => string;
  /** The computer's hardware identity; null where it gives none. */
  hardwareId: () => Promise<string | null>;
  /** The workspace's git writes, one at a time (`PersonalExtensions`). */
  write: <T>(write: () => Promise<T>) => Promise<T>;
  /** GitHub through the app's own sign-in; undefined while signed out. */
  github: () => ShareGitHub | undefined;
  /** The ids of panels the captain added from elsewhere, which a restored panel must not take the place of. */
  added?: () => readonly string[];
  now: () => number;
  /** Tells the windows the view changed. */
  changed?: () => void;
  log?: (message: string) => void;
  delayMs?: number;
};

/**
 * The panels backup (docs/personal-panels.md, "Backing up your panels").
 * Until the captain attaches a repository it does nothing: no timer, no
 * read of the computer's identity, no change in the workspace. Attached, it
 * pushes the workspace's main to this install's own branch about ten
 * minutes after a commit and once on attach, outside the workspace's write
 * queue and one push at a time, and stops on any refusal and says why.
 */
export class PanelsBackup {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pushing = false;
  private again = false;
  /** Ends the push that is running, for a stop or another repository. */
  private running: AbortController | undefined;
  /** A workspace write landed while a push ran, so the push's end sets the timer. */
  private changedMeanwhile = false;
  private disposed = false;

  constructor(private readonly options: PanelsBackupOptions) {}

  view(): BackupView {
    const record = this.options.record.read();
    return {
      repository: record
        ? { name: record.repository.name, private: record.repository.private }
        : null,
      lastBackup: record?.lastPush
        ? { at: record.lastPush.at, branch: record.lastPush.branch }
        : null,
      failure: record?.failure?.text ?? null,
      working: this.pushing,
      signedIn: this.options.github() !== undefined,
    };
  }

  /** A workspace write finished: an attached backup pushes about ten minutes on. */
  noteWrite(): void {
    const record = this.options.record.read();
    if (this.disposed || !record || (record.failure && !record.failure.retrying) || this.timer)
      return;
    if (this.pushing) {
      this.changedMeanwhile = true;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      background.start("push-the-backup", this.pushNow());
    }, this.options.delayMs ?? BACKUP_DELAY_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async attach(ask: BackupAttach): Promise<BackupAnswer> {
    try {
      const repository = await this.resolve(ask);
      const held = this.options.record.read();
      const hardware = await this.options.hardwareId();
      // The app's own files leave git's reach in one commit, and only now.
      await this.options.write(async () => {
        await excludePaths(this.options.workspaceDir, appManagedPaths());
        await untrackPaths(
          this.options.workspaceDir,
          appManagedPaths(),
          // i18n-exempt: a commit message in the workspace's git history, read by the agents
          "stop tracking the app's own files",
        );
      });
      const base = (await rootCommit(this.options.workspaceDir)) ?? "";
      const record: BackupRecord = {
        repository,
        install: held?.install ?? newInstallId(this.options.kind),
        base,
        ...(hardware === null
          ? { machineSalt: held?.machineSalt ?? randomBytes(8).toString("hex") }
          : {}),
      };
      this.running?.abort();
      this.options.record.write(record);
      this.options.changed?.();
      background.start("push-the-backup", this.pushNow());
      return { ok: true, text: m.backupAttached({ name: repository.name }) };
    } catch (caught) {
      return this.answered(caught);
    }
  }

  /**
   * Stops backing up: forgets the attach and the timer, and ends a push that
   * is running. What the repository already holds stays there.
   */
  stop(): BackupAnswer {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.changedMeanwhile = false;
    this.again = false;
    this.running?.abort();
    if (!this.options.record.attached()) return { ok: false, text: m.backupNotAttached() };
    this.options.record.clear();
    this.options.changed?.();
    return { ok: true, text: m.backupStopped() };
  }

  /** A push after one stopped on a refusal; "Backed up." only once the workspace's main is in the repository. */
  async retry(): Promise<BackupAnswer> {
    const record = this.options.record.read();
    if (!record) return { ok: false, text: m.backupNotAttached() };
    const { failure: _stopped, ...rest } = record;
    this.options.record.write(rest);
    const outcome = await this.pushNow();
    const failure = this.options.record.read()?.failure;
    if (failure) return { ok: false, text: failure.text };
    return outcome === "backed-up"
      ? { ok: true, text: m.backupDone() }
      : { ok: false, text: m.backupNotSentYet() };
  }

  /** The repositories the app's GitHub sign-in can push to, for a window to offer; none while signed out. */
  async repositories(): Promise<BackupRepositories> {
    const github = this.options.github();
    if (!github) return { ok: true, text: "", repositories: [] };
    try {
      return { ok: true, text: "", repositories: await github.writableRepositories() };
    } catch (caught) {
      const { text } = this.answered(caught);
      return { ok: false, text, repositories: [] };
    }
  }

  async installs(repository?: string): Promise<BackupInstalls> {
    try {
      const address = await this.addressFor(repository);
      const record = this.options.record.read();
      // A reseeded workspace shares no history with the recorded branch, which then holds panels it lost.
      const sameWorkspace =
        record !== null && (await rootCommit(this.options.workspaceDir)) === record.base;
      const own =
        sameWorkspace && record.machine && record.install
          ? installBranch(record.machine, record.install)
          : null;
      // This install's own branch holds only what is already here, and an empty head has nothing to copy.
      const installs = (await listInstalls(address)).filter(
        (each) => each.panels.length > 0 && `refs/heads/${each.branch}` !== own,
      );
      return { ok: true, text: "", installs };
    } catch (caught) {
      const { text } = this.answered(caught);
      return { ok: false, text, installs: [] };
    }
  }

  async restore(ask: BackupRestore): Promise<BackupAnswer> {
    try {
      const address = await this.addressFor(ask.repository);
      const result = await restorePanels(this.options.workspaceDir, address, ask, {
        // A panel added from elsewhere holds its id, and the workspace's own panel would win it.
        exists: (id) =>
          this.options.added?.().includes(id)
            ? Promise.resolve(true)
            : stat(join(this.options.workspaceDir, id)).then(
                () => true,
                () => false,
              ),
        exclusive: (write) => this.options.write(write),
      });
      if (result.restored.length === 0) return { ok: false, text: m.backupAlreadyHere() };
      const panels = formatList(result.restored);
      return {
        ok: true,
        text:
          result.kept.length > 0
            ? m.backupRestoredKept({ panels, kept: formatList(result.kept) })
            : m.backupRestored({ panels }),
      };
    } catch (caught) {
      return this.answered(caught);
    }
  }

  private answered(caught: unknown): BackupAnswer {
    if (caught instanceof BackupRefusal)
      return {
        ok: false,
        text: caught.message,
        ...(caught.asks ? { asks: caught.asks } : {}),
        ...(caught.token ? { token: caught.token } : {}),
      };
    // i18n-exempt: a log line for the person reading logs, which stays English
    this.options.log?.(`panels backup: ${withoutSignIns(String(caught))}`);
    return { ok: false, text: requestFailure(caught) };
  }

  private async addressFor(repository: string | undefined): Promise<string> {
    if (repository !== undefined) return (await this.restoreSource(repository)).address;
    const record = this.options.record.read();
    if (!record) throw new BackupRefusal(m.backupChooseRepository());
    return record.repository.address;
  }

  /**
   * Restore brings code into the workspace, where it runs with the grants its
   * manifest names. So it reads only the attached repository or a GitHub one
   * the sign-in can push to, which GitHub's own answer for the repository gives; the word of anyone else's repository is not taken.
   */
  private async restoreSource(repository: string): Promise<ResolvedRepository> {
    const resolved = await this.resolve({
      how: "repository",
      value: repository,
      allowPublic: true,
    });
    if (this.options.record.read()?.repository.id === resolved.id) return resolved;
    if (resolved.canPush) return resolved;
    throw new BackupRefusal(m.backupRestoreOwnOnly());
  }

  private async resolve(ask: BackupAttach): Promise<ResolvedRepository> {
    const github = this.options.github();
    if (ask.how === "create") {
      if (!github) throw new BackupRefusal(m.backupSignInFirst());
      const made = await github.createRepository(
        DEFAULT_REPOSITORY_NAME,
        // i18n-exempt: the new repository's description on GitHub, read there by anyone with access
        "A private backup of Infinitary panels",
        { private: true },
      );
      return githubRepository(made);
    }
    refusePassword(ask.value);
    const name = githubName(ask.value);
    if (name) {
      if (!github) throw new BackupRefusal(m.backupSignInFirst());
      const found = await github.repository(name);
      if (!found) throw new BackupRefusal(m.backupNoRepository({ name }));
      if (!found.private && !ask.allowPublic)
        throw new BackupRefusal(m.backupPublic({ name: found.fullName }), "public");
      return githubRepository(found);
    }
    const address = plainAddress(ask.value);
    if (!address) throw new BackupRefusal(m.backupBadAddress());
    // Only GitHub says whether a repository is private; a folder on this computer is private already.
    if (!isFolder(address) && !ask.allowPublic)
      throw new BackupRefusal(m.backupUnknownPrivacy({ name: address }), "public");
    return { address, id: address, name: address, private: null };
  }

  /**
   * This computer's segment of the branch. It is kept from the first push
   * and reused while the hardware source gives the same tag, so renaming
   * the computer does not start a branch; another computer's tag differs,
   * and it starts its own. The source is fixed at attach: the salt when the
   * hardware could not be read then, else the read. With neither and no
   * segment kept it answers null, and the push waits for the next write.
   */
  private async machine(record: BackupRecord): Promise<string | null> {
    const hardware = record.machineSalt ?? (await this.options.hardwareId());
    if (hardware === null) return record.machine ?? null;
    const tag = machineTag(hardware, record.repository.id);
    if (record.machine?.endsWith(`-${tag}`)) return record.machine;
    return machineSegment({
      computerName: this.options.computerName(),
      hardwareId: hardware,
      repositoryId: record.repository.id,
    });
  }

  /** Whether the attach this push started from is still the held one. */
  private stillAttached(record: BackupRecord): boolean {
    const held = this.options.record.read();
    return held !== null && held.repository.id === record.repository.id;
  }

  /**
   * GitHub's answer for the attached repository, read again before each push:
   * it may have become public since the attach, or been replaced under the
   * same name. Nothing is sent then, and the captain is asked.
   */
  private async recheck(record: BackupRecord): Promise<void> {
    const github = this.options.github();
    const name =
      record.repository.private === null ? undefined : githubName(record.repository.address);
    if (!name) return;
    // Nothing is sent unread; signing in again lifts this without a press.
    if (!github) throw new BackupWaiting(m.backupSignInFirst());
    const found = await github.repository(name);
    if (!found) throw new BackupRefusal(m.backupNoRepository({ name }));
    if (String(found.id) !== record.repository.id)
      throw new BackupRefusal(m.backupOtherRepository({ name }));
    if (!found.private && record.repository.private !== false)
      throw new BackupRefusal(m.backupPublic({ name: found.fullName }), "public");
  }

  /**
   * One push at a time, never inside the workspace's write queue: a push
   * waits on the network and a commit must not wait behind it. It runs on
   * a commit id, so a commit landing meanwhile is only the next push's.
   * Answers whether main is now in the repository, a push already running
   * or nothing to send yet.
   */
  private async pushNow(): Promise<"backed-up" | "busy" | "waiting"> {
    if (this.pushing) {
      this.again = true;
      return "busy";
    }
    const first = this.options.record.read();
    if (this.disposed || !first || (first.failure && !first.failure.retrying)) return "waiting";
    this.pushing = true;
    this.options.changed?.();
    const controller = new AbortController();
    this.running = controller;
    let record = first;
    let retryLater = false;
    try {
      const dir = this.options.workspaceDir;
      const commit = await mainCommit(dir);
      if (!commit) return "waiting";
      const root = await rootCommit(dir);
      // A workspace made anew after a wipe shares no history with the branch
      // this install wrote, and a push over it would rewind, so it starts its own.
      if (root && root !== record.base) {
        const { lastPush: _written, ...fresh } = record;
        record =
          record.base === ""
            ? { ...record, base: root }
            : { ...fresh, base: root, install: newInstallId(this.options.kind) };
      }
      if (record.lastPush?.commit === commit) return "backed-up";
      const machine = await this.machine(record);
      if (machine === null) return "waiting";
      // A stop while the push waited on git forgets the attach for good.
      if (!this.stillAttached(record)) return "waiting";
      record = { ...record, machine };
      await this.recheck(record);
      if (controller.signal.aborted || !this.stillAttached(record)) return "waiting";
      const branch = installBranch(machine, record.install);
      await pushCommit(dir, record.repository.address, commit, branch, controller.signal);
      if (!this.stillAttached(record)) return "waiting";
      const { failure: _cleared, ...kept } = record;
      this.options.record.write({
        ...kept,
        lastPush: { at: this.options.now(), commit, branch: branch.slice("refs/heads/".length) },
      });
      return "backed-up";
    } catch (caught) {
      // A push ended by a stop or another attach says nothing.
      if (controller.signal.aborted) return "waiting";
      const { text, stops } = classifyFailure(caught);
      // i18n-exempt: a log line for the person reading logs, which stays English
      this.options.log?.(`panels backup failed: ${withoutSignIns(String(caught))}`);
      if (!this.stillAttached(record)) return "waiting";
      this.options.record.write({
        ...record,
        failure: { at: this.options.now(), text, ...(stops ? {} : { retrying: true as const }) },
      });
      retryLater = !stops;
      return "waiting";
    } finally {
      this.pushing = false;
      if (this.running === controller) this.running = undefined;
      this.options.changed?.();
      if (this.again) {
        this.again = false;
        background.start("push-the-backup", this.pushNow());
      } else if (this.changedMeanwhile || retryLater) {
        this.changedMeanwhile = false;
        this.noteWrite();
      }
    }
  }
}

function githubRepository(repository: {
  id: number;
  fullName: string;
  private: boolean;
  canPush?: boolean;
}): ResolvedRepository {
  return {
    address: `https://github.com/${repository.fullName}.git`,
    id: String(repository.id),
    name: repository.fullName,
    private: repository.private,
    canPush: repository.canPush === true,
  };
}
