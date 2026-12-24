// Written by `node scripts/migration-order.ts --write` from src/core/storage/migration-steps/. Never edit it by hand.
import type { Migration } from "./migration";
import { migration as cardRowEndingsStep } from "./migration-steps/card-row-endings";
import { migration as cardLinkUnlimitedStep } from "./migration-steps/card-link-unlimited";
import { migration as cardAppNoteStep } from "./migration-steps/card-app-note";

export const MIGRATION_STEPS: readonly Migration[] = [
  cardRowEndingsStep,
  cardLinkUnlimitedStep,
  cardAppNoteStep,
];
