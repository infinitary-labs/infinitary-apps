import {
  type ListReviewThreadsInput,
  type ReviewThreadPage,
  type ReviewThreadResult,
  type SetReviewThreadInput,
  threadNodeId,
} from "@shared/reviewThreads";
import { z } from "zod";
import type { ForgeApiResponse } from "../../api";
import {
  ForgeAllowanceSpent,
  ForgeError,
  ForgeWriteError,
  isSignInForgeFailure,
} from "../../forge";
import { answerFailureOf, graphqlFailureOf, graphqlPermissionDenied } from "./failures";

// i18n-exempt: GraphQL field selection, not display text
const THREAD_FIELDS = "id isResolved viewerCanResolve viewerCanUnresolve";
const LIST_THREADS = `query ReviewThreads($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 30, after: $after) {
        nodes { ${THREAD_FIELDS} comments(first: 1) { nodes { url } } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;
const READ_THREAD_TARGET = `query ReviewThreadTarget($owner: String!, $name: String!, $number: Int!, $id: ID!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { id state headRefName headRepository { nameWithOwner } } }
  node(id: $id) { ... on PullRequestReviewThread { ${THREAD_FIELDS} pullRequest { id } comments(first: 1) { nodes { url } } } }
}`;
const THREAD_MUTATIONS = {
  resolve: "resolveReviewThread",
  unresolve: "unresolveReviewThread",
} as const;

const graphEnvelope = z.object({
  data: z.record(z.string(), z.unknown()).nullish(),
  errors: z
    .array(z.object({ type: z.string().optional(), message: z.string().optional() }))
    .optional(),
  message: z.string().optional(),
});

export function reviewThreadGraphqlData(
  answer: ForgeApiResponse,
  place: string,
  writing: boolean,
): unknown {
  if (answer.status !== 200) {
    const error = answerFailureOf(answer, "POST", "/graphql", place);
    if (writing && error.failure === "permission" && !(error instanceof ForgeAllowanceSpent))
      throw new ForgeWriteError("failed", "permission", error.message);
    throw error;
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(answer.body);
  } catch {
    throw new ForgeError("refused", "GitHub did not return a JSON review thread response.");
  }
  const parsed = graphEnvelope.safeParse(envelope);
  if (parsed.success) {
    const { data, errors, message } = parsed.data;
    // The mutation has one root field. Its null value confirms no result; a
    // payload alongside errors leaves the effect uncertain, even if permission was refused.
    const hasPayload = Object.values(data ?? {}).some((value) => value != null);
    if (!writing || !hasPayload) {
      const error = graphqlFailureOf(
        { data: hasPayload ? data : undefined, errors, message },
        answer,
        place,
      );
      if (error instanceof ForgeAllowanceSpent) throw error;
      if (graphqlPermissionDenied(errors)) {
        const reason = errors?.find(({ message }) => message)?.message;
        // i18n-exempt: review-thread tool refusal served to the crewmate
        const words = `GitHub refused access to the review thread.${reason ? ` ${reason}` : ""}`;
        if (writing) throw new ForgeWriteError("failed", "permission", words);
        throw new ForgeError("permission", words);
      }
      if (!writing && errors?.length && errors.every(({ type }) => type === "NOT_FOUND")) {
        const reason = errors.find(({ message }) => message)?.message;
        throw new ForgeError("not-found", reason ?? "GitHub could not find the review thread.");
      }
    }
    if (hasPayload && !errors?.length) return data;
  }
  throw new ForgeError("refused", "GitHub did not return a complete review thread response.");
}

const reading = z.object({ id: threadNodeId, isResolved: z.boolean() });
const permissions = reading.extend({
  viewerCanResolve: z.boolean(),
  viewerCanUnresolve: z.boolean(),
});
const firstComment = z.object({ nodes: z.array(z.object({ url: z.string() })).max(1) });
const listData = z.object({
  repository: z.object({
    pullRequest: z.object({
      reviewThreads: z.object({
        nodes: z
          .array(
            permissions.extend({
              comments: firstComment,
            }),
          )
          .max(30),
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
      }),
    }),
  }),
});
const targetData = z.object({
  repository: z.object({
    pullRequest: z.object({
      id: z.string().min(1),
      state: z.string(),
      headRefName: z.string(),
      headRepository: z.object({ nameWithOwner: z.string() }),
    }),
  }),
  node: permissions.extend({ pullRequest: z.object({ id: z.string() }), comments: firstComment }),
});

type Graphql = (
  query: string,
  variables: Record<string, unknown>,
  beforeSend?: () => void,
) => Promise<unknown>;
type PullLocation = { owner: string; name: string; number: number };

export async function listReviewThreads(
  graphql: Graphql,
  pull: PullLocation,
  { after }: ListReviewThreadsInput,
): Promise<ReviewThreadPage> {
  const parsed = listData.safeParse(await graphql(LIST_THREADS, { ...pull, after }));
  if (!parsed.success)
    throw new ForgeError("refused", "GitHub did not return a complete review thread page.");
  const { nodes, pageInfo } = parsed.data.repository.pullRequest.reviewThreads;
  if (pageInfo.hasNextPage && (!pageInfo.endCursor || pageInfo.endCursor === after))
    throw new ForgeError("refused", "GitHub did not return a new cursor for the next thread page.");
  return {
    threads: nodes.map(({ comments, ...thread }) => ({
      ...thread,
      commentUrl: comments.nodes[0]?.url ?? null,
    })),
    ...(pageInfo.hasNextPage && pageInfo.endCursor ? { nextCursor: pageInfo.endCursor } : {}),
  };
}

export async function setReviewThread(
  graphql: Graphql,
  pull: PullLocation,
  { threadId: id, resolution }: SetReviewThreadInput,
  head: { branch: string; repository: string },
  beforeSend: () => void,
): Promise<ReviewThreadResult> {
  const target = await graphql(READ_THREAD_TARGET, { ...pull, id }).catch((error: unknown) => {
    if (error instanceof ForgeError && !(error instanceof ForgeAllowanceSpent)) {
      if (error.failure === "not-found")
        throw new ForgeError("not-found", `${error.message} ${listForId}`);
      if (error.failure === "permission")
        throw new ForgeError("permission", permissionWords(error.message));
    }
    throw error;
  });
  const parsed = targetData.safeParse(target);
  if (!parsed.success)
    throw new ForgeError(
      "refused",
      `GitHub did not identify that thread and its pull request. ${listForId}`,
    );
  const {
    repository: { pullRequest },
    node,
  } = parsed.data;
  if (
    node.id !== id ||
    node.pullRequest.id !== pullRequest.id ||
    pullRequest.state !== "OPEN" ||
    pullRequest.headRefName !== head.branch ||
    pullRequest.headRepository.nameWithOwner.toLowerCase() !== head.repository.toLowerCase()
  )
    throw new ForgeError(
      "refused",
      "The thread is not on the named open pull request for this task's branch.",
    );
  const isResolved = resolution === "resolve";
  if (node.isResolved === isResolved) return { id, isResolved, changed: false };
  const commentUrl = node.comments.nodes[0]?.url;
  if (!(isResolved ? node.viewerCanResolve : node.viewerCanUnresolve))
    throw new ForgeError(
      "permission",
      // i18n-exempt: review-thread tool refusal served to the crewmate
      permissionWords(`GitHub does not let this sign-in ${resolution} that thread.`, commentUrl),
    );
  const mutation = THREAD_MUTATIONS[resolution];
  let sent = false;
  try {
    const data = await graphql(
      `mutation SetReviewThread($id: ID!) { ${mutation}(input: {threadId: $id}) { thread { id isResolved } } }`,
      { id },
      () => {
        beforeSend();
        sent = true;
      },
    );
    const result = z.object({ [mutation]: z.object({ thread: reading }) }).safeParse(data);
    if (result.success) {
      const thread = result.data[mutation]?.thread;
      if (thread?.id === id && thread.isResolved === isResolved)
        return { ...thread, changed: true };
    }
  } catch (error) {
    if (
      error instanceof ForgeWriteError &&
      error.outcome === "failed" &&
      error.failure === "permission"
    )
      throw new ForgeWriteError("failed", "permission", permissionWords(error.message, commentUrl));
    if (
      !sent ||
      (error instanceof ForgeError && error.beforeSend) ||
      error instanceof ForgeAllowanceSpent ||
      error instanceof ForgeWriteError ||
      isSignInForgeFailure(error)
    )
      throw error;
    throw unconfirmed(error instanceof ForgeError ? error.message : undefined);
  }
  throw unconfirmed();
}

// i18n-exempt: review-thread tool refusal served to the crewmate
const listForId = "List the review threads for this pull request and use an id from that list.";

function permissionWords(reason: string, commentUrl?: string): string {
  // i18n-exempt: review-thread tool refusal served to the crewmate
  return `${reason} Leave the thread unchanged and give the person its link${commentUrl ? `: ${commentUrl}` : " if you have it."}`;
}

function unconfirmed(detail?: string): ForgeWriteError {
  return new ForgeWriteError(
    "uncertain",
    "refused",
    `GitHub did not confirm the thread's new state. List review threads before trying again.${detail ? ` ${detail}` : ""}`,
  );
}
