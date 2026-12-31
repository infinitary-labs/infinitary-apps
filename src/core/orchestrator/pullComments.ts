import { createHash } from "node:crypto";
import type { BatchMember, OpenBatch } from "@shared/batches";
import {
  type CommentCursor,
  PULL_REQUEST_COMMENTS_WAKE,
  type PullCommentFact,
} from "@shared/pullComments";
import type { RepoView } from "@shared/repos";
import { type Forge, ForgeError, type ForgePull, type ForgePullComment } from "../forge";
import { currentChange } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { type ChangeContext, numberLabel } from "./changeContext";
import { observePullReview } from "./pullReviews";

/**
 * Comments on a pull request (docs/forge.md, "Comments on a pull request"):
 * while a runbook that asks for the comment wake is on, the quiet refresh
 * reads new comments on each live task's pull request, and each pass of a
 * batch reads its batch's, when the host's last-changed time moved, or at
 * every pass on a host whose time can stand still while a comment arrives.
 * New comments by others reach the crewmate as one wake per reading,
 * naming each one's id, kind, author, the author's relation and place,
 * never its words. Every judgment about them is the runbook's.
 */
export class PullComments {
  constructor(
    private readonly context: ChangeContext,
    /** Whether an enabled runbook asks for the comment wake, read at each use. */
    private readonly watched: () => boolean,
  ) {}

  private get options() {
    return this.context.options;
  }

  /** One reading of the task's own current pull request, from the quiet refresh. */
  async readTask(taskId: string): Promise<void> {
    if (!this.watched()) return;
    const record = this.options.tasks.get(taskId);
    if (!record || TaskService.isClosed(record) || !told(record)) return;
    const located = this.context.locate(taskId);
    if ("said" in located) return;
    const { forge } = located;
    const number = currentChange(record.delivery, located.branch).number;
    if (number === undefined || !forge.pull || !forge.pullComments) return;
    const pull = await this.context.readPull(taskId, forge, number);
    observePullReview(this.options.tasks, taskId, pull, this.context.now(), true);
    if (pull.merged || pull.state !== "open") return;
    const before = record.delivery?.commentCursor;
    const cursor = before?.number === number ? before : undefined;
    const read = await this.newComments(
      forge,
      pull,
      cursor,
      () => new Set(this.options.tasks.get(taskId)?.delivery?.sentComments),
    );
    if (!read) return;
    const reason = unreadReason(read, cursor?.unreadTold);
    if (read.fresh.length > 0 || reason)
      this.wake(
        taskId,
        numberLabel(forge, number),
        number,
        read.fresh.map(factOf),
        undefined,
        reason,
      );
    this.options.tasks.delivery.recordChangeEvidence(taskId, {
      commentCursor: toldCursor(read.cursor, reason, cursor?.unreadTold),
    });
    reportIncomplete(read);
  }

  /**
   * One reading of a batch's pull request, from the batch's pass: each new
   * comment goes to the changes whose commit touches the file it is on, or
   * to every change of the batch when it names no file or none matches.
   * The batch's cursor is kept on each of its changes' tasks.
   */
  async readBatch(input: {
    repo: RepoView;
    open: OpenBatch;
    pull: ForgePull;
    forge: Forge;
  }): Promise<void> {
    const { open, pull, forge } = input;
    if (!this.watched() || !forge.pullComments || open.number === undefined) return;
    if (pull.merged || pull.state !== "open") return;
    const number = open.number;
    const members = open.members.filter((member) => {
      const record = this.options.tasks.get(member.taskId);
      return record !== undefined && told(record);
    });
    if (members.length === 0) return;
    const cursor = open.members
      .map((member) => this.options.tasks.get(member.taskId)?.delivery?.commentCursor)
      .find((kept) => kept?.number === number);
    const own = () =>
      new Set(
        open.members.flatMap(
          (member) => this.options.tasks.get(member.taskId)?.delivery?.sentComments ?? [],
        ),
      );
    const read = await this.newComments(forge, pull, cursor, own);
    if (!read) return;
    const files = new Map<string, Promise<string[]>>();
    const touched = (member: BatchMember): Promise<string[]> => {
      let found = files.get(member.commit);
      if (!found) {
        found = (
          forge.commitFiles
            ? forge.commitFiles(member.commit)
            : changedPaths(input.repo.path, member.commit)
        ).catch(() => []);
        files.set(member.commit, found);
      }
      return found;
    };
    const given = new Map<string, PullCommentFact[]>();
    for (const comment of read.fresh) {
      let to = open.members;
      if (comment.path && open.members.length > 1) {
        const path = comment.path;
        const about: BatchMember[] = [];
        for (const member of open.members)
          if ((await touched(member)).includes(path)) about.push(member);
        // Only when no change whose files could be read matches is the note about every change.
        if (about.length > 0) to = about;
      }
      for (const member of to)
        given.set(member.taskId, [...(given.get(member.taskId) ?? []), factOf(comment)]);
    }
    const change = numberLabel(forge, number);
    // Once per merge request, not once per change: the batch's own cursor decides, and one crewmate hears it.
    const reason = unreadReason(read, cursor?.unreadTold);
    const hearer = members.find((member) => given.has(member.taskId)) ?? members[0];
    for (const member of members) {
      const comments = given.get(member.taskId);
      const say = reason !== undefined && member.taskId === hearer?.taskId;
      if (comments || say)
        this.wake(
          member.taskId,
          change,
          number,
          comments ?? [],
          { commit: member.commit, changes: open.members.length },
          say ? reason : undefined,
        );
      this.options.tasks.delivery.recordChangeEvidence(member.taskId, {
        commentCursor: toldCursor(read.cursor, reason, cursor?.unreadTold),
      });
    }
    reportIncomplete(read);
  }

  /**
   * The comments new since the cursor, left out the task's own and the
   * app's story comment, read after the host answers so a reply sent during
   * the reading counts as the task's own; undefined while the pull request has not changed
   * since the cursor's reading, so no comment is asked for, except on a host
   * whose time can stand still while a comment arrives
   * (`commentsIgnoreUpdatedAt`), which is asked at every pass.
   */
  private async newComments(
    forge: Forge,
    pull: ForgePull,
    cursor: CommentCursor | undefined,
    sent: () => ReadonlySet<number>,
  ): Promise<
    | {
        fresh: ForgePullComment[];
        cursor: CommentCursor;
        incomplete?: string;
        leftOut?: true;
      }
    | undefined
  > {
    if (!forge.pullComments) return undefined;
    if (
      !forge.commentsIgnoreUpdatedAt &&
      cursor &&
      pull.updatedAt !== undefined &&
      cursor.updatedAt === pull.updatedAt
    )
      return undefined;
    const seen = new Set(cursor?.seen);
    const comments = await forge.pullComments(pull.number, cursor?.updatedAt, seen);
    const own = sent();
    const fresh = comments.filter(
      (comment) =>
        !seen.has(comment.id) &&
        !own.has(comment.id) &&
        !(comment.reviewId !== undefined && own.has(comment.reviewId)) &&
        !comment.story &&
        !comment.empty,
    );
    for (const comment of comments) seen.add(comment.id);
    return {
      fresh,
      ...(comments.incomplete !== undefined ? { incomplete: comments.incomplete } : {}),
      ...(comments.leftOut ? { leftOut: true as const } : {}),
      cursor: {
        number: pull.number,
        ...(pull.updatedAt !== undefined ? { updatedAt: pull.updatedAt } : {}),
        seen: [...seen],
      },
    };
  }

  /** One wake per reading, named by the comments it carries and by an unread reason when a bound left discussions out. */
  private wake(
    taskId: string,
    change: string,
    number: number,
    comments: PullCommentFact[],
    batch: { commit: string; changes: number } | undefined,
    unread: string | undefined,
  ): void {
    const ids = comments.map((comment) => comment.id).join(",");
    const once = `pull-comments:${number}:${createHash("sha256")
      .update(`${unread ?? ""}:${ids}`)
      .digest("hex")
      .slice(0, 16)}`;
    this.options.steer?.(taskId, {
      facts: {
        kind: "pull-comments",
        change,
        comments,
        ...(batch ? { batch } : {}),
        ...(unread ? { unread } : {}),
      },
      once,
    });
  }
}

/** A bound's reason, unless this merge request was already told that same reason. */
function unreadReason(
  read: { leftOut?: true; incomplete?: string },
  told: readonly string[] | undefined,
): string | undefined {
  if (read.leftOut !== true || read.incomplete === undefined) return undefined;
  return told?.includes(read.incomplete) ? undefined : read.incomplete;
}

/** Keeps each reason already told, so a later pass says only a new one. */
function toldCursor(
  cursor: CommentCursor,
  reason: string | undefined,
  told: readonly string[] | undefined,
): CommentCursor {
  if (!reason && !told?.length) return cursor;
  return { ...cursor, unreadTold: reason ? [...(told ?? []), reason] : [...(told ?? [])] };
}

/**
 * A reading the host could not carry to its end: the comments it read have woken
 * and are kept, and the failure then reaches the caller's log, so a pass is never
 * recorded as a complete one. A bound also names `unread` on that wake, once.
 */
function reportIncomplete(read: { incomplete?: string }): void {
  if (read.incomplete !== undefined) throw new ForgeError("transient", read.incomplete);
}

/** Whether the guidance the task's crewmate was served asks for the comment wake. */
export function told(record: TaskRecord): boolean {
  return record.delivery?.servedWakes?.includes(PULL_REQUEST_COMMENTS_WAKE) === true;
}

function factOf(comment: ForgePullComment): PullCommentFact {
  return {
    id: comment.id,
    kind: comment.kind,
    author: comment.author,
    relation: comment.relation,
    ...(comment.path !== undefined ? { path: comment.path } : {}),
    ...(comment.line !== undefined ? { line: comment.line } : {}),
    ...(comment.replyTo !== undefined ? { replyTo: comment.replyTo } : {}),
    ...(comment.discussion !== undefined ? { discussion: comment.discussion } : {}),
  };
}

/**
 * The paths a commit changes against its first parent, read from the
 * project's own copy: complete where a host's own diff may stop at a file
 * limit and still answer. Renames are not detected, so a moved file lists
 * both its old and new name whatever the person's Git settings say, and names
 * are kept exactly as Git writes them. A commit the copy does not hold names
 * none, which hands a note no readable change matches to every change.
 */
async function changedPaths(repoDir: string, commit: string): Promise<string[]> {
  const out = await git(
    repoDir,
    [
      "diff-tree",
      "--root",
      "--no-commit-id",
      "--name-only",
      "--no-renames",
      "-r",
      "-m",
      "--first-parent",
      "-z",
      commit,
    ],
    { trim: false },
  );
  return out.split("\0").filter(Boolean);
}
