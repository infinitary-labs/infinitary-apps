import { z } from "zod";
import { type Card, onStage } from "./cards";

export const cardInventoryEntrySchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  viewed: z.boolean().nullable(),
});
export const cardInventorySchema = z.array(cardInventoryEntrySchema);

export function cardInventory(cards: readonly Card[]): z.infer<typeof cardInventorySchema> {
  return cards
    .filter((card) => !card.ended && onStage(card))
    .map((card) => ({
      id: card.id,
      title: card.title,
      viewed: card.currentUpdateSeen ?? null,
    }));
}
