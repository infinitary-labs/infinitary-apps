import { access } from "node:fs/promises";
import { HERE } from "@shared/deviceNames";
import { DeviceOutOfReachError } from "../connection/connection";
import { ComputerBehindError, contractChange, listsChange } from "../connection/contractChanges";
import { git } from "../workspace/git";
import { landingBranch } from "../workspace/localLand";
import type { PlacedCopiesOptions } from "./placedCopies";
import { workingCopyAccount } from "./workingCopyAccount";

/** A computer takes a task of a project the home keeps on itself, from a seed (`local-project-seed.md`). */
const LOCAL_PROJECT_SEED = contractChange("local-project-seed");
/** A computer's clone of a project takes the home's branch its work merges into (`landing-branch-seed.md`). */
const LANDING_BRANCH_SEED = contractChange("landing-branch-seed");

/** What `PlacedCopies` lends `LandingSeeds`. */
type LandingSeedsHost = {
  seed(
    deviceId: string,
    taskId: string,
    repoId?: string,
    clone?: { origin: string; account?: string },
  ): Promise<string>;
  /** Where another computer clones the project from; undefined for one kept here alone. */
  clonedFrom(repoId: string): Promise<{ origin: string } | undefined>;
};

/**
 * The branch a task's work merges into here, as the computer its working copy
 * is on needs it (docs/helper/landing-branch-on-other-computers.md).
 */
export class LandingSeeds {
  constructor(
    private readonly options: PlacedCopiesOptions,
    private readonly host: LandingSeedsHost,
  ) {}

  /**
   * The commit of the branch the task's work merges into here, when a start
   * here would take it over the project's origin; undefined for a task that
   * merges elsewhere, and where the home holds no version of it: its folder is
   * gone, which stops no task elsewhere, or it has no such working branch yet.
   * Throws where that branch cannot be read, since a start from the origin
   * could silently be from an older version.
   */
  async ahead(repoId: string, taskId: string): Promise<string | undefined> {
    const { mergesHere, startsHere, homeRepo, workingBranch } = this.options;
    if (!startsHere || !mergesHere?.(repoId, taskId)) return undefined;
    const repoDir = await homeRepo(repoId);
    if (!repoDir) return undefined;
    const gone = await access(repoDir).then(
      () => false,
      (caught: NodeJS.ErrnoException) => caught.code === "ENOENT",
    );
    if (gone) return undefined;
    const working = workingBranch?.(repoId, taskId)?.trim();
    if (working) {
      // Empty for a branch that is not there; a repository git cannot read throws.
      const ref = `refs/heads/${working}`;
      if (!(await git(repoDir, ["for-each-ref", "--format=%(refname)", ref]))) return undefined;
    }
    const into = await landingBranch(repoDir, working);
    if (!into)
      // i18n-exempt: error text the first mate words for the captain.
      throw new Error(
        `${this.options.projectName(repoId) ?? "The project"} has no branch to start from on ${HERE.this}.`,
      );
    const start = await startsHere(repoDir, into);
    return start.ref === into ? start.sha : undefined;
  }

  needLocalProject(deviceId: string, repoId: string): void {
    if (listsChange(this.options.devices.version(deviceId)?.changes, LOCAL_PROJECT_SEED)) return;
    throw new ComputerBehindError(
      // i18n-exempt: served to the first mate, which words it for the captain.
      `${this.options.deviceName(deviceId)} must be updated before it can run tasks of ${this.options.projectName(repoId) ?? "a project"}, which is kept on ${HERE.this} only.`,
      deviceId,
      LOCAL_PROJECT_SEED,
    );
  }

  needLandingBranch(deviceId: string, repoId: string, taskId: string): void {
    if (listsChange(this.options.devices.version(deviceId)?.changes, LANDING_BRANCH_SEED)) return;
    throw new ComputerBehindError(
      // i18n-exempt: served to the first mate, which words it for the captain.
      `${this.options.deviceName(deviceId)} must be updated before it can start from ${this.options.projectName(repoId) ?? "the project"}'s newest version, which is on ${HERE.this} and not at its origin.`,
      deviceId,
      LANDING_BRANCH_SEED,
      () => this.options.mergesHere?.(repoId, taskId) === true,
    );
  }

  /**
   * Sends that branch to a computer a task moves to, where it is ahead of the
   * origin: the work itself crosses in its own bundle, and by this commit that
   * computer tells which of it the origin lacks (`checkoutEnv`). A branch that
   * cannot be read, or a computer from before this, stops no move.
   */
  async sendBeforeMove(
    deviceId: string,
    taskId: string,
    repoId: string,
    origin: string,
  ): Promise<void> {
    if (!listsChange(this.options.devices.version(deviceId)?.changes, LANDING_BRANCH_SEED)) return;
    if (!(await this.ahead(repoId, taskId).catch(() => undefined))) return;
    await this.host.seed(deviceId, taskId, repoId, {
      origin,
      ...workingCopyAccount(this.options, deviceId, repoId),
    });
  }

  /**
   * Sends that branch, as it stands now, to the computer the task's working
   * copy is on, and answers the commit, which that copy's repository then
   * holds. Undefined for a task whose working copy is here. Throws, saying
   * why, when that computer could not take it.
   */
  async send(taskId: string): Promise<string | undefined> {
    const record = this.options.tasks.get(taskId);
    const deviceId = record?.deviceId;
    if (!record || !deviceId) return undefined;
    const { repoId } = record;
    if (!repoId) return this.host.seed(deviceId, taskId);
    // Not connected says nothing of its version.
    if (!this.options.devices.version(deviceId)) throw new DeviceOutOfReachError();
    const project = await this.host.clonedFrom(repoId);
    if (!project) {
      this.needLocalProject(deviceId, repoId);
      return this.host.seed(deviceId, taskId, repoId);
    }
    this.needLandingBranch(deviceId, repoId, taskId);
    return this.host.seed(deviceId, taskId, repoId, {
      origin: project.origin,
      ...workingCopyAccount(this.options, deviceId, repoId),
    });
  }
}
