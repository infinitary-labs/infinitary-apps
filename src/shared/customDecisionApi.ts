import { z } from "zod";

// i18n-exempt: System One is the protocol's proper name.
export const CUSTOM_DECISION_PROTOCOL_NAME = "System One";

const price = z.number().min(0).max(1_000_000);
const model = z.object({
  id: z.string().trim().min(1).max(256),
  name: z.string().trim().min(1).max(128),
  cost: z.object({ input: price, output: price }),
});

const definition = z.object({
  name: z.string().trim().min(1).max(64),
  api: z.literal("typesafe-system-one"),
  headers: z.record(z.string().min(1).max(128), z.string().min(1).max(8192)).optional(),
  models: z
    .array(model)
    .min(1)
    .max(256)
    .refine((models) => new Set(models.map((entry) => entry.id)).size === models.length),
});

const url = z.string().trim().min(1).max(4096);
export const customDecisionApiSchema = z.union([
  definition.extend({ baseUrl: url, endpointUrl: z.never().optional() }),
  definition.extend({ endpointUrl: url, baseUrl: z.never().optional() }),
]);
export type CustomDecisionApi = z.infer<typeof customDecisionApiSchema>;

export function customDecisionAddress(definition: CustomDecisionApi) {
  return definition.endpointUrl !== undefined
    ? { url: definition.endpointUrl, kind: "system-one-endpoint" as const }
    : { url: definition.baseUrl, kind: "base" as const };
}

export const isCustomDecisionProvider = (id: string) => id.startsWith("custom-decision-");

export const customDecisionActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("add"),
    definition: customDecisionApiSchema,
    unencryptedApproved: z.boolean(),
  }),
  z.object({
    kind: z.literal("approve"),
    revision: z.string().uuid(),
    unencryptedApproved: z.boolean(),
  }),
  z.object({ kind: z.literal("remove"), provider: z.string() }),
]);
export type CustomDecisionAction = z.infer<typeof customDecisionActionSchema>;

export const customDecisionConnectionSchema = z.object({
  name: z.string(),
  baseUrl: z.string().optional(),
  headerNames: z.array(z.string()).optional(),
  state: z.enum(["ready", "pending", "invalid"]),
  provider: z.string().optional(),
  revision: z.string().uuid().optional(),
});
