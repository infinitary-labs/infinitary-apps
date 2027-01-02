/**
 * `waiting-base`: practice skipped it because of another change it is built on, named by
 * `ahead`, which has not merged: held back while that change is out of line, waiting for it to
 * combine, or left out until it is brought onto that change's version in line; for a pull
 * request stacked on a branch no change in the line or the open batch has, `ahead` names the
 * open task whose branch that is.
 * `waiting-repair`: held back for an earlier rebuild, read only from a record an earlier version
 * of the app saved.
 * `clashes`: it clashes on a held batch's early run, where practice tells no rebuild until
 * that run's commit becomes the batch's version.
 * `clashes-change`: it clashes with the change `ahead` names, and no crewmate rebuilds it: none is
 * told yet, or none can be, as for a reviewed pull request.
 * `clashes-branch`: the same with the branch work goes into. `moved`: its pushed branch is no
 * longer at the approved version. `refused`: the batch cannot take it, for `reason`.
 */
export const PRACTICE_LINE_STATES = [
  "fits",
  "rebuilding",
  "waiting-repair",
  "waiting-base",
  "clashes",
  "clashes-change",
  "clashes-branch",
  "moved",
  "refused",
] as const;
export type PracticeLineState = (typeof PRACTICE_LINE_STATES)[number];

export type BatchPracticeSnapshot = {
  /** The open batch head practiced against, or null when practiced against the default branch alone. */
  onto: string | null;
  /** Whether practice ran against a verified held batch snapshot (never mixing waiting work into it). */
  held: boolean;
  /** Present when practice ran onto a stale held batch's early run, whose commit `onto` names. */
  trial?: true;
  /** The branch work goes into, present only while an entry clashes with it. */
  branch?: string;
  entries: {
    taskId: string;
    head: string;
    state: PracticeLineState;
    ahead?: string;
    reason?: string;
  }[];
  /** The change whose try is under way, never saved. */
  trying?: { taskId: string; head: string };
};
