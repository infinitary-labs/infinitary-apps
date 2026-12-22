import { z } from "zod";

/**
 * A link between one of the home's custom API connections and one on a
 * computer that runs work (docs/custom-api.md, "Linked connections"):
 * each computer keeps its own random `fm-custom-…` provider id, and the
 * link pairs a model id of the home's connection with one of the other's.
 */
export const customLinkPairSchema = z.object({
  homeModelId: z.string().min(1).max(256),
  remoteModelId: z.string().min(1).max(256),
});
export type CustomLinkPair = z.infer<typeof customLinkPairSchema>;

export const customLinkSchema = z.object({
  /** The computer that runs work whose connection this links. */
  deviceId: z.string().min(1).max(64),
  /** Its connection's provider id (`fm-custom-…`). */
  remoteProviderId: z.string().min(1).max(128),
  /** This computer's connection's provider id. */
  homeProviderId: z.string().min(1).max(128),
  models: z.array(customLinkPairSchema).max(64),
});
export type CustomLink = z.infer<typeof customLinkSchema>;
export type CustomLinkInput = CustomLink;

/**
 * The same link as the work computer keeps it (`inf:sign-ins:custom-link`):
 * its own connection's provider id and the home's, and the same model pairs.
 */
export const customLinkMirrorSchema = z.object({
  remoteProviderId: z.string().min(1).max(128),
  homeProviderId: z.string().min(1).max(128),
  models: z.array(customLinkPairSchema).max(64),
});
export type CustomLinkMirror = z.infer<typeof customLinkMirrorSchema>;

/** A home connection that may be linked to one of a work computer's, as Settings lists them. */
export const customLinkCandidateSchema = z.object({
  homeProviderId: z.string().min(1).max(128),
  label: z.string(),
  baseUrl: z.string(),
  protocol: z.string(),
  models: z.array(z.object({ id: z.string(), checked: z.boolean() })),
});
export type CustomLinkCandidate = z.infer<typeof customLinkCandidateSchema>;

/**
 * One work computer's custom connection as Settings draws its link: the
 * link covering it, or the home connections it may link to, and its own
 * paired model ids.
 */
export const customLinkViewSchema = z.object({
  deviceId: z.string(),
  remoteProviderId: z.string(),
  link: customLinkSchema.nullable(),
  candidates: z.array(customLinkCandidateSchema),
  /** The linked connections' names where they are saved, when a link covers this one. */
  homeLabel: z.string().optional(),
  remoteLabel: z.string().optional(),
});
export type CustomLinkView = z.infer<typeof customLinkViewSchema>;

/** Save's answer: saved, or why it was refused in words a person reads. */
export const customLinkSaveResultSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), text: z.string() }),
]);
export type CustomLinkSaveResult = z.infer<typeof customLinkSaveResultSchema>;

/** The link as the work computer holds it, for the home's report. */
export function customLinkMirror(link: CustomLink): CustomLinkMirror {
  return {
    remoteProviderId: link.remoteProviderId,
    homeProviderId: link.homeProviderId,
    models: link.models,
  };
}

type Model = { provider: string; id: string };

/** The work computer's provider id and paired model id for a home model, when a link pairs them. */
export function linkedModelThere(
  link: Pick<CustomLink, "remoteProviderId" | "homeProviderId" | "models">,
  model: Model,
): Model | undefined {
  if (link.homeProviderId !== model.provider) return undefined;
  const pair = link.models.find((entry) => entry.homeModelId === model.id);
  return pair ? { provider: link.remoteProviderId, id: pair.remoteModelId } : undefined;
}

/** The home provider id and paired model id for a work computer's model, when a link pairs them. */
export function linkedModelHome(
  link: Pick<CustomLink, "remoteProviderId" | "homeProviderId" | "models">,
  model: Model,
): Model | undefined {
  if (link.remoteProviderId !== model.provider) return undefined;
  const pair = link.models.find((entry) => entry.remoteModelId === model.id);
  return pair ? { provider: link.homeProviderId, id: pair.homeModelId } : undefined;
}
