import { createHash } from "node:crypto";
import type { BatchMember, OpenBatch } from "@shared/batches";
import {
  type CommentCursor,
  PULL_REQUEST_COMMENTS_WAKE,
  type PullCommentFact,
} from "@shared/pullComments";
import type { RepoView } from "@shared/repos";
import type { ListReviewThreadsInput, SetReviewThreadInput } from "@shared/reviewThreads";
import { onlyAnswers } from "@shared/routingPolicy";
import { type Forge, ForgeError, type ForgePull, type ForgePullComment } from "../forge";
import { callsByTask } from "../forge/callOwners";
import { throwIfGivenUp } from "../session/requestLimit";
import { currentChange, isHostRaisedShape } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { cover } from "../yeses/outsideYeses";
import { type ChangeContext, numberLabel } from "./changeContext";
import { publicationRepo } from "./publicationRepo";
import { observePullReview } from "./pullReviews";
import { deliverableOf, hasMerge } from "./workShape";

/**
 * Comments on a pull request (docs/forge.md, "Comments on a pull request"):
 * while a runbook that asks for the comment wake is on, the quiet refresh
 * reads new comments on each live task's pull request, and each pass of a
 * batch reads its batch's, only when the host's last-changed time moved.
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

  async listReviewThreads(taskId: string, input: ListReviewThreadsInput): Promise<string> {
    const { forge } = this.reviewThreadTarget(taskId, input.pullNumber);
    const list = forge.listReviewThreads?.bind(forge);
    if (!list)
      throw new ForgeError("unsupported", "This project has no GitHub review thread reader.");
    return JSON.stringify(await callsByTask(taskId, () => list(input)));
  }

  async setReviewThread(taskId: string, input: SetReviewThreadInput): Promise<string> {
    const { forge, branch, origin } = this.reviewThreadTarget(taskId, input.pullNumber);
    const set = forge.setReviewThread?.bind(forge);
    if (!set)
      throw new ForgeError("unsupported", "This project has no GitHub review thread writer.");
    const result = await callsByTask(taskId, () =>
      set(input, branch, () => {
        throwIfGivenUp();
        const current = this.reviewThreadTarget(taskId, input.pullNumber);
        if (current.branch !== branch || current.origin !== origin)
          throw new ForgeError("refused", "The task's pull request changed; nothing was sent.");
        const { record } = current;
        const permission = cover(
          {
            kind: "api",
            signIn: { via: "project" },
            own: true,
            runStart: () => false,
            standing: () => undefined,
          },
          {
            kind: "task",
            taskId,
            reader: false,
            // This tool sends only writes that go without a kept approval.
            mode: "ask",
            answers: onlyAnswers(record.shape),
            sideEffect: record.shape?.side_effect === true,
            project: true,
          },
        );
        if (!("goes" in permission))
          throw new ForgeError(
            "permission",
            // i18n-exempt: tool refusal served to the crewmate
            "Changing this review thread needs approval. Nothing was sent. The person can change the thread on GitHub.",
            true,
          );
      }),
    );
    return JSON.stringify(result);
  }

  /** Selecting another pull request for checks never grants permission to resolve its threads. */
  private reviewThreadTarget(taskId: string, number: number) {
    const located = this.context.locate(taskId, "check", "own");
    if ("said" in located) throw new ForgeError("refused", located.said);
    const { record, forge, repo, branch } = located;
    if (
      !repo ||
      forge.kind !== "github" ||
      TaskService.isClosed(record) ||
      !hasMerge(record, deliverableOf(record)) ||
      isHostRaisedShape(record.shape) ||
      record.shape?.unsafe_data_reader ||
      record.shape?.in_place ||
      this.context.savedOwnNumber(located) !== number
    )
      throw new ForgeError(
        "permission",
        "Review threads are available only on this task's own GitHub pull request.",
      );
    return { record, forge, branch, origin: publicationRepo(record, repo).origin };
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
    if (read.fresh.length > 0)
      this.wake(taskId, numberLabel(forge, number), number, read.fresh.map(factOf));
    this.options.tasks.delivery.recordChangeEvidence(taskId, { commentCursor: read.cursor });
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
        found = forge.commitFiles
          ? forge.commitFiles(member.commit).catch(() => [])
          : Promise.resolve([]);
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
        // A file no change of the batch touched is about every change.
        if (about.length > 0) to = about;
      }
      for (const member of to)
        given.set(member.taskId, [...(given.get(member.taskId) ?? []), factOf(comment)]);
    }
    const change = numberLabel(forge, number);
    for (const member of members) {
      const comments = given.get(member.taskId);
      if (comments)
        this.wake(member.taskId, change, number, comments, {
          commit: member.commit,
          changes: open.members.length,
        });
      this.options.tasks.delivery.recordChangeEvidence(member.taskId, {
        commentCursor: read.cursor,
      });
    }
  }

  /**
   * The comments new since the cursor, left out the task's own and the
   * app's story comments, read after GitHub answers so a reply sent during
   * the reading counts as the task's own; undefined while the pull request has not changed
   * since the cursor's reading, so no comment is asked for.
   */
  private async newComments(
    forge: Forge,
    pull: ForgePull,
    cursor: CommentCursor | undefined,
    sent: () => ReadonlySet<number>,
  ): Promise<{ fresh: ForgePullComment[]; cursor: CommentCursor } | undefined> {
    if (!forge.pullComments) return undefined;
    if (cursor && pull.updatedAt !== undefined && cursor.updatedAt === pull.updatedAt)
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
      cursor: {
        number: pull.number,
        ...(pull.updatedAt !== undefined ? { updatedAt: pull.updatedAt } : {}),
        seen: [...seen],
      },
    };
  }

  /** One wake per reading, named by the comments it carries so the inbox queues it once. */
  private wake(
    taskId: string,
    change: string,
    number: number,
    comments: PullCommentFact[],
    batch?: { commit: string; changes: number },
  ): void {
    const ids = comments.map((comment) => comment.id).join(",");
    const once = `pull-comments:${number}:${createHash("sha256").update(ids).digest("hex").slice(0, 16)}`;
    this.options.steer?.(taskId, {
      facts: { kind: "pull-comments", change, comments, ...(batch ? { batch } : {}) },
      once,
    });
  }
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
  };
}
