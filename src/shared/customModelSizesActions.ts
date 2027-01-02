import { z } from "zod";
import type { ActionLine } from "./actionLine";
import type { CustomApiView } from "./customApi";
import { said } from "./i18n/said";

export const customModelSizesLines = {
  "custom-model-sizes": {
    area: "intelligence",
    tier: "asked",
    change: "inf:accounts:custom:model-sizes:set",
    current: "inf:accounts:custom:list",
    value: z.strictObject({
      accountId: z.string().min(1),
      model: z.string().min(1).max(256),
      context: z.number().int().positive(),
      output: z.number().int().positive(),
    }),
    // i18n-exempt: The action description is served to the model, not shown to a person.
    line: "Change the context and output sizes of one model on an approved custom connection on the first mate's computer. The model is checked against its approved address before the change is saved; the key, address and headers cannot be changed. File-followed and paused connections cannot be changed.",
    toRequest: (v) => [v.accountId, v.model, v.context, v.output],
    readValue: (c) => ({
      connections: (c as CustomApiView[]).map((connection) => ({
        accountId: connection.accountId,
        label: connection.label,
        enabled: connection.enabled,
        followed: Boolean(connection.file || connection.home),
        models: connection.models.map(({ id, context, output }) => ({ id, context, output })),
      })),
    }),
    trailOf: ([accountId, model, context, output], result, before) => {
      if (!(result as { changed: boolean }).changed) return null;
      const connection = (before as CustomApiView[]).find((entry) => entry.accountId === accountId);
      return { connection: connection?.label ?? accountId, model, context, output };
    },
    // i18n-exempt: The saved English line is the fallback beside the localized fact.
    done: (v) => `changed ${v.model} on ${v.connection}: context ${v.context}, output ${v.output}`,
    doneSaid: (v, lead) =>
      said("feedCustomModelSizes", {
        who: lead.who,
        connection: String(v.connection),
        model: String(v.model),
        context: String(v.context),
        output: String(v.output),
      }),
  },
} as const satisfies Record<string, ActionLine>;
