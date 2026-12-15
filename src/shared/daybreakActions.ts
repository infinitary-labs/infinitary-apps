import { z } from "zod";
import type { AccountView } from "./accounts";
import type { ActionLine } from "./actions";
import { withOptional } from "./withOptional";

export const daybreakLines = {
  "account-daybreak": {
    area: "intelligence",
    tier: "own-words",
    change: "inf:accounts:daybreak",
    current: "inf:accounts:list",
    value: z.strictObject({
      accountId: z.string().min(1),
      on: z.boolean(),
      deviceId: z.string().min(1).max(64).optional(),
    }),
    // i18n-exempt: the first mate's action instructions, served only to the model
    line: "Turn an account's Daybreak Blue setting on or off only on typed captain words. It requests Blue for eligible sessions on that account, not entitlement or confirmation. Off omits the selection and never forces Standard. For another computer's own account, also pass deviceId. Never turn it off or change accounts to work around a failed Blue response.",
    toRequest: (v) => withOptional([v.accountId, v.on], v.deviceId),
    readValue: (c) => ({
      accounts: (c as AccountView[]).map((a) => ({ id: a.id, daybreak: a.daybreak })),
    }),
    // i18n-exempt: the action receipt is served only to the first mate model
    done: (v) => `account ${v.accountId} Daybreak Blue ${v.on ? "on" : "off"}`,
  },
} as const satisfies Record<string, ActionLine>;
