import { z } from "zod";
import { gitPushRepositorySchema, taskPushBranchesSchema } from "./gitPush";
import { browserPolicyAnswerSchema } from "./managedPolicy";
import { privateSiteSchema } from "./privateSites";
import { placedTaskIdSchema } from "./workIdentity";
import { staySchema } from "./workStay";

export const workLiveReads = {
  // The home lends its private sites list as a task opens a page; the helper keeps no copy
  // (docs/task-browser.md, "Private sites").
  "inf:work:private-sites": {
    effect: "read",
    request: z.tuple([z.strictObject({ task: placedTaskIdSchema })]),
    response: z.object({ sites: z.array(privateSiteSchema) }),
  },
  // Either computer's disableBuiltInBrowserEngine wins. The helper keeps the home's last
  // answer for use offline and across restarts (docs/managed-policy.md, "On every computer").
  "inf:work:browser-policy": {
    effect: "read",
    request: z.tuple([z.strictObject({ task: placedTaskIdSchema })]),
    response: browserPolicyAnswerSchema,
  },
  // Live authority for this task and destination must not replay a kept callback answer
  // (docs/forge.md, "Crew git through the app").
  "inf:work:git-push-branches": {
    effect: "read",
    request: z.tuple([
      z.strictObject({
        task: placedTaskIdSchema,
        stay: staySchema.optional(),
        destination: gitPushRepositorySchema,
      }),
    ]),
    response: taskPushBranchesSchema,
  },
} as const;
