import { type AuthorMerge, mergeSourceSchema } from "@shared/authorMerge";
import { type Static, Type } from "typebox";
import { zodParameter } from "../session/tools";

// i18n-exempt: merge-card parameters served only to a crewmate
export const authorMergeParams = {
  auto_merge: Type.Optional(
    Type.Boolean({
      description:
        "Only after the app returns merge facts. Recommend true only under one current permission covering the entire change; false to ask the captain, including when unsure. Never permission itself.",
    }),
  ),
  merge_source: Type.Optional(
    zodParameter<NonNullable<AuthorMerge["mergeSource"]>>(mergeSourceSchema, {
      description:
        "For auto_merge true, cite the returned facts, authority and risk conditions, and what each direction asks.",
    }),
  ),
};

const answer = Type.Object(authorMergeParams);
export function authorMergeOf({ auto_merge, merge_source }: Static<typeof answer>): AuthorMerge {
  return auto_merge === undefined
    ? { requestMergeFacts: true }
    : { autoMerge: auto_merge, ...(merge_source ? { mergeSource: merge_source } : {}) };
}
